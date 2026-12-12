/**
 * Stub cards: finding them and creating one for a Bunpro review.
 *
 * A new stub copies Bunpro's state: due on the
 * Anki day of Bunpro's next review; interval = the Bunpro stage's interval;
 * ease chosen so Anki's SM-2 → FSRS conversion gives the difficulty replayed
 * from Bunpro's pass/fail counts.
 */
import { anki, ankiMulti, ankiRpc, AnkiError } from "./connect";
import { Fsrs6 } from "./fsrs";
import type { DeckConfig } from "./setup";
import { type Item, itemLink, type ReviewState } from "@/bunpro/items";
import { MASTER_STAGE, stageDays } from "@/bunpro/stages";
import { type AnkiLink, dropPending } from "@/storage";

const DAY_MS = 86_400_000;
const MIN_FACTOR = 1300;
/** Anki's default starting ease, used when the preset has no FSRS-6 parameters. */
const DEFAULT_FACTOR = 2500;

export interface StubPlan {
    /** Days, the Bunpro stage's interval. */
    ivl: number;
    factor: number;
    reps: number;
    lapses: number;
    /** Anki days from today; 0 = due today. */
    dueInDays: number;
    /** Replayed FSRS difficulty; null if the preset has no FSRS-6 parameters. */
    difficulty: number | null;
    neverAnswered: boolean;
    /** Master: Bunpro's next review is far off or never; the stub is due one interval out. */
    mastered: boolean;
}

/** Anki's current day as a calendar date ("2026-12-11"), by Anki's rollover. */
export async function ankiToday(): Promise<string> {
    const { day } = await ankiRpc<{ day: string }>("statistics.getToday");
    return day;
}

/** A time's calendar date in the browser's (the user's) time zone. */
export function localDate(time: number): string {
    const d = new Date(time);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Whole days from one calendar date to another. */
export const daysBetween = (from: string, to: string) =>
    Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);

/** A calendar date `days` after `date`. */
export function addDays(date: string, days: number): string {
    return new Date(Date.parse(date) + days * DAY_MS)
        .toISOString()
        .slice(0, 10);
}

export function planStub(
    review: ReviewState,
    preset: Pick<DeckConfig, "fsrsParams6" | "sm2Retention">,
    /** Anki's today, from `ankiToday`. */
    today: string,
    now = Date.now(),
): StubPlan {
    const ivl = stageDays(review.streak);
    const reps = review.timesStudied;
    const lapses = Math.round(reps * (1 - review.accuracy / 100));
    const mastered = review.streak >= MASTER_STAGE;

    const params = Array.isArray(preset.fsrsParams6) ? preset.fsrsParams6 : [];
    let difficulty: number | null = null;
    let factor = DEFAULT_FACTOR;
    if (params.length === 21) {
        const fsrs = new Fsrs6(params, Number(preset.sm2Retention ?? 0.9));
        difficulty = fsrs.replayD(reps, lapses);
        factor = Math.max(
            MIN_FACTOR,
            Math.round(fsrs.easeFor(difficulty, ivl) * 1000),
        );
    }

    // The local calendar date of Bunpro's next review, not the Anki day that
    // time falls in: with daily Review Queueing Timing Bunpro's reviews come
    // due at 3 AM, before a 4 AM Anki rollover, so the Anki day would be the
    // day before. With hourly timing, items due between midnight and Anki's
    // rollover come due a few hours early in Anki, which is harmless.
    const next = review.nextReview ? Date.parse(review.nextReview) : now;
    let dueInDays =
        next <= now ? 0 : Math.max(0, daysBetween(today, localDate(next)));
    // Mastered items get a far-off next review (or none to come); start Anki's
    // schedule one interval out instead.
    if (mastered) dueInDays = Math.min(dueInDays, ivl);

    return {
        ivl,
        factor,
        reps,
        lapses,
        dueInDays,
        difficulty,
        neverAnswered: reps === 0,
        mastered,
    };
}

export interface StubInfo {
    noteId: number;
    cardId: number;
    reviewId: number;
    /** Anki's interval in days. */
    interval: number;
    type: number;
    queue: number;
}

/** The stub for an item, if there is one. */
export async function findStub(
    link: AnkiLink,
    item: Item,
): Promise<StubInfo | null> {
    const cards = await anki<number[]>("findCards", {
        query: `mid:${link.noteTypeId} "ReviewableType:${item.type}" "ReviewableId:${item.id}"`,
    });
    if (cards.length === 0) return null;
    // cardsInfo includes the note's fields: one request instead of notesInfo + cardsInfo.
    const [card] = await anki<
        {
            cardId: number;
            note: number;
            fields: Record<string, { value: string }>;
            interval: number;
            type: number;
            queue: number;
        }[]
    >("cardsInfo", { cards: [cards[0]] });
    return {
        noteId: card.note,
        cardId: card.cardId,
        reviewId: Number(card.fields.ReviewId?.value),
        interval: card.interval,
        type: card.type,
        queue: card.queue,
    };
}

/** Reads what the plan needs from the linked deck's preset. */
export async function readLinkedPreset(link: AnkiLink) {
    const deckName = await anki<string>("deckNameFromId", {
        deckId: link.deckId,
    });
    const config = await anki<DeckConfig>("getDeckConfig", { deck: deckName });
    return { deckName, config };
}

/** Creates the stub. Removes the note again if any later step fails. */
/** Adds a stub note (a new card) for the review; returns its note and card. */
export async function addStubNote(
    link: AnkiLink,
    item: Item,
    review: ReviewState,
): Promise<{ noteId: number; cardId: number }> {
    const deckName = await anki<string>("deckNameFromId", {
        deckId: link.deckId,
    });
    const modelName = await anki<string>("modelNameFromId", {
        modelId: link.noteTypeId,
    });
    const noteId = await anki<number>("addNote", {
        note: {
            deckName,
            modelName,
            fields: {
                ReviewId: String(review.id),
                ReviewableType: item.type,
                ReviewableId: String(item.id),
                Name: item.title,
                Link: itemLink(item),
            },
            options: { allowDuplicate: true },
            tags: ["bunpro-fsrs"],
        },
    });
    const [cardId] = await anki<number[]>("findCards", {
        query: `nid:${noteId}`,
    });
    return { noteId, cardId };
}

export async function createStub(
    link: AnkiLink,
    item: Item,
    review: ReviewState,
    plan: StubPlan,
): Promise<StubInfo> {
    if (await findStub(link, item))
        throw new AnkiError(`"${item.title}" already has a stub.`);
    const { noteId, cardId } = await addStubNote(link, item, review);
    try {
        await anki("setDueDate", {
            cards: [cardId],
            days: String(plan.dueInDays),
        });
        // warning_check is required for ivl/factor; values must be integers.
        const set = await anki<boolean[]>("setSpecificValueOfCard", {
            card: cardId,
            keys: ["ivl", "factor", "reps", "lapses"],
            newValues: [plan.ivl, plan.factor, plan.reps, plan.lapses],
            warning_check: true,
        });
        if (!set.every(Boolean))
            throw new AnkiError("Anki refused the card's scheduling values.");
        const stub = await findStub(link, item);
        if (!stub || stub.interval !== plan.ivl || stub.type !== 2) {
            throw new AnkiError("The stub's scheduling didn't stick.");
        }
        return stub;
    } catch (error) {
        await anki("deleteNotes", { notes: [noteId] }).catch(() => undefined);
        throw error;
    }
}

export interface StubStatus {
    /** "review", "relearning", … as Anki reports it. */
    type: string;
    ivl: number;
    factor: number;
    reps: number;
    lapses: number;
    /** Anki days from today (negative = overdue); null if not due by day (e.g. relearning). */
    dueInDays: number | null;
    /** Anki's FSRS memory; `estimated` until the first answer, when Anki derives it from ivl and ease. */
    memory: {
        stability: number;
        difficulty: number;
        estimated: boolean;
    } | null;
    /** Probability of recall today; null without a memory state or due day. */
    retrievability: number | null;
}

interface CardRecord {
    scheduling: {
        type: string;
        due: { kind: string; day?: number; at?: string } | null;
        intervalDays: number;
        repetitions: number;
        lapses: number;
        sm2EasePermille: number;
        fsrsMemory: { difficulty: number; stabilityDays: number } | null;
    };
}

/** The stub's current scheduling, from Anki. */
export async function stubStatus(
    stub: StubInfo,
    preset: Pick<DeckConfig, "fsrsParams6" | "sm2Retention">,
): Promise<StubStatus> {
    const { scheduling: s } = await ankiRpc<CardRecord>("cards.get", {
        id: String(stub.cardId),
    });
    const dueInDays =
        s.due?.kind === "day" && s.due.day !== undefined
            ? await daysUntil(s.due.day, stub.cardId)
            : null;

    const params = Array.isArray(preset.fsrsParams6) ? preset.fsrsParams6 : [];
    const fsrs =
        params.length === 21
            ? new Fsrs6(params, Number(preset.sm2Retention ?? 0.9))
            : null;
    let memory: StubStatus["memory"] = null;
    if (s.fsrsMemory) {
        memory = {
            stability: s.fsrsMemory.stabilityDays,
            difficulty: s.fsrsMemory.difficulty,
            estimated: false,
        };
    } else if (fsrs && s.type === "review" && s.intervalDays > 0) {
        memory = {
            ...fsrs.stateFromSm2(s.sm2EasePermille / 1000, s.intervalDays),
            estimated: true,
        };
    }
    // A review card was last answered one interval before its due day.
    const retrievability =
        fsrs && memory && dueInDays !== null && s.type === "review"
            ? fsrs.retrievability(
                  Math.max(0, s.intervalDays - dueInDays),
                  memory.stability,
              )
            : null;

    return {
        type: s.type,
        ivl: s.intervalDays,
        factor: s.sm2EasePermille,
        reps: s.repetitions,
        lapses: s.lapses,
        dueInDays,
        memory,
        retrievability,
    };
}

/** Today's Anki day number, cached until Anki's next rollover. */
let today: { number: number; until: number } | null = null;

/**
 * Anki's day number for today. AnkiConnect reports due days as day numbers
 * but not today's; `prop:due` searches count from today. One batch finds a
 * review card due at a known offset, one read gives its day number.
 */
export function ankiDayNumber(): Promise<number | null> {
    // Callers in parallel share one lookup.
    inFlight ??= lookUpDayNumber().finally(() => {
        inFlight = null;
    });
    return inFlight;
}

let inFlight: Promise<number | null> | null = null;

async function lookUpDayNumber(): Promise<number | null> {
    const { nextDayAt } = await ankiRpc<{ nextDayAt: string }>(
        "statistics.getToday",
    );
    const until = Date.parse(nextDayAt);
    if (today && today.until === until) return today.number;

    // Near offsets first (usually enough); wider only if nothing is due near today.
    for (const offsets of [
        [0, 1, -1, 2, -2, 3, -3],
        Array.from({ length: 57 }, (_, i) => i + 4).flatMap((k) => [k, -k]),
    ]) {
        const found = await ankiMulti<number[]>(
            offsets.map((k) => ({
                action: "findCards",
                // prop:due also matches (re)learning cards due within the
                // day, which have a time, not a day number; skip them.
                params: { query: `is:review -is:learn prop:due=${k}` },
            })),
        );
        for (const [index, cards] of found.entries()) {
            if (!cards || cards.length === 0) continue;
            const { scheduling } = await ankiRpc<CardRecord>("cards.get", {
                id: String(cards[0]),
            });
            if (
                scheduling.due?.kind !== "day" ||
                scheduling.due.day === undefined
            )
                continue;
            today = { number: scheduling.due.day - offsets[index], until };
            return today.number;
        }
    }
    return null;
}
/** Days until a due day number (negative = overdue). */
async function daysUntil(
    dueDay: number,
    cardId: number,
): Promise<number | null> {
    const number = await ankiDayNumber();
    if (number !== null) return dueDay - number;
    return daysUntilDueSearch(cardId);
}

/** Fallback without any review card near today: binary search with `prop:due`. */
async function daysUntilDueSearch(cardId: number): Promise<number | null> {
    const dueBy = async (days: number) =>
        (
            await anki<number[]>("findCards", {
                query: `cid:${cardId} prop:due<=${days}`,
            })
        ).length > 0;
    let lo = -36_500;
    let hi = 36_500;
    if (!(await dueBy(hi))) return null;
    while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (await dueBy(mid)) hi = mid;
        else lo = mid + 1;
    }
    return lo;
}

/** The stub for a Bunpro review ID, by its ReviewId field. */
export async function findStubByReviewId(
    link: AnkiLink,
    reviewId: number,
): Promise<{
    noteId: number;
    cardId: number;
    name: string;
    reviewableType: string;
    reviewableId: number;
} | null> {
    const cards = await anki<number[]>("findCards", {
        query: `mid:${link.noteTypeId} "ReviewId:${reviewId}"`,
    });
    if (cards.length === 0) return null;
    const [card] = await anki<
        {
            cardId: number;
            note: number;
            fields: Record<string, { value: string }>;
        }[]
    >("cardsInfo", { cards: [cards[0]] });
    return {
        noteId: card.note,
        cardId: card.cardId,
        name: card.fields.Name?.value ?? "",
        reviewableType: card.fields.ReviewableType?.value.trim() ?? "",
        reviewableId: Number(card.fields.ReviewableId?.value),
    };
}

/**
 * Answers the stub as Anki's own reviewer would (AnkiConnect `answerCards`).
 * False if Anki refused: card suspended, buried, or open in Anki's reviewer.
 */
export async function answerStub(
    cardId: number,
    ease: 1 | 3,
): Promise<boolean> {
    const [ok] = await anki<boolean[]>("answerCards", {
        answers: [{ cardId, ease }],
    });
    return ok === true;
}

/** "suspended" or "buried" if Anki won't take answers for the card; else null. */
export async function stubBlocked(
    cardId: number,
): Promise<"suspended" | "buried" | null> {
    const [info] = await anki<({ queue: number } | Record<string, never>)[]>(
        "cardsInfo",
        { cards: [cardId] },
    );
    const queue = info && "queue" in info ? info.queue : 0;
    // Anki's queues: -1 suspended, -2 buried by a sibling, -3 buried by hand.
    if (queue === -1) return "suspended";
    if (queue === -2 || queue === -3) return "buried";
    return null;
}

/** Card type, interval and due date (Anki calendar date) after an answer. */
export async function cardState(cardId: number): Promise<{
    type: number;
    interval: number;
    /** Anki's due date, e.g. "2027-01-07"; null if due at a time ((re)learning). */
    dueDate: string | null;
    /** Due time in ms since epoch for (re)learning steps; null if due by day. */
    dueAt: number | null;
}> {
    const [{ scheduling: s }, number, today] = await Promise.all([
        ankiRpc<CardRecord>("cards.get", { id: String(cardId) }),
        ankiDayNumber(),
        ankiToday(),
    ]);
    const type =
        { new: 0, learning: 1, review: 2, relearning: 3 }[s.type] ?? -1;
    const dueDate =
        s.due?.kind === "day" && s.due.day !== undefined && number !== null
            ? addDays(today, s.due.day - number)
            : null;
    const dueAt =
        s.due?.kind === "timestamp" && s.due.at ? Date.parse(s.due.at) : null;
    return { type, interval: s.intervalDays, dueDate, dueAt };
}

export interface StubNote {
    noteId: number;
    reviewId: number;
}

/** Every item that has a stub, by "GrammarPoint:12" key (one lookup for the whole note type). */
export async function bridgedItems(
    link: AnkiLink,
): Promise<Map<string, StubNote>> {
    const notes = await anki<number[]>("findNotes", {
        query: `mid:${link.noteTypeId}`,
    });
    const stubs = new Map<string, StubNote>();
    for (let i = 0; i < notes.length; i += 500) {
        const info = await anki<
            { noteId: number; fields: Record<string, { value: string }> }[]
        >("notesInfo", { notes: notes.slice(i, i + 500) });
        for (const note of info) {
            const type = note.fields.ReviewableType?.value.trim();
            const id = Number(note.fields.ReviewableId?.value);
            if (type && id)
                stubs.set(`${type}:${id}`, {
                    noteId: note.noteId,
                    reviewId: Number(note.fields.ReviewId?.value),
                });
        }
    }
    return stubs;
}

/** How many stubs the linked note type has. */
export async function countStubs(link: AnkiLink): Promise<number> {
    const notes = await anki<number[]>("findNotes", {
        query: `mid:${link.noteTypeId}`,
    });
    return notes.length;
}

/**
 * Unbridges: deletes the stubs (their Anki review history goes with them) and
 * drops answers still waiting for them. The Bunpro items keep their current
 * stage and next review, so Bunpro takes over from Anki's last due date.
 */
export async function deleteStubs(stubs: StubNote[]): Promise<void> {
    for (let i = 0; i < stubs.length; i += 500) {
        await anki("deleteNotes", {
            notes: stubs.slice(i, i + 500).map((s) => s.noteId),
        });
    }
    dropPending(new Set(stubs.map((s) => s.reviewId)));
}

/** Deletes every note of the linked stub note type; returns how many. */
export async function deleteAllStubs(link: AnkiLink): Promise<number> {
    const notes = await anki<number[]>("findNotes", {
        query: `mid:${link.noteTypeId}`,
    });
    for (let i = 0; i < notes.length; i += 500) {
        await anki("deleteNotes", { notes: notes.slice(i, i + 500) });
    }
    return notes.length;
}

export interface StubEntry {
    item: Item;
    review: ReviewState;
    plan: StubPlan;
}

export interface BulkResult {
    created: number;
    failed: { title: string; reason: string }[];
}

/** Notes per batch: a handful of AnkiConnect requests each. */
const BULK_BATCH = 50;

/**
 * Creates many stubs, BULK_BATCH at a time, each as createStub does it (add,
 * due date, scheduling values, read back). A stub whose values didn't stick
 * is deleted and reported; the rest are kept. Callers skip items that already
 * have a stub.
 */
export async function createStubs(
    link: AnkiLink,
    entries: StubEntry[],
    onProgress?: (done: number, total: number) => void,
): Promise<BulkResult> {
    const deckName = await anki<string>("deckNameFromId", {
        deckId: link.deckId,
    });
    const modelName = await anki<string>("modelNameFromId", {
        modelId: link.noteTypeId,
    });
    const result: BulkResult = { created: 0, failed: [] };

    for (let start = 0; start < entries.length; start += BULK_BATCH) {
        onProgress?.(start, entries.length);
        const batch = entries.slice(start, start + BULK_BATCH);
        const noteIds = await ankiMulti<number>(
            batch.map(({ item, review }) => ({
                action: "addNote",
                params: {
                    note: {
                        deckName,
                        modelName,
                        fields: {
                            ReviewId: String(review.id),
                            ReviewableType: item.type,
                            ReviewableId: String(item.id),
                            Name: item.title,
                            Link: itemLink(item),
                        },
                        options: { allowDuplicate: true },
                        tags: ["bunpro-fsrs"],
                    },
                },
            })),
        );
        const added: (StubEntry & { noteId: number })[] = [];
        batch.forEach((entry, i) => {
            const noteId = noteIds[i];
            if (noteId) added.push({ ...entry, noteId });
            else
                result.failed.push({
                    title: entry.item.title,
                    reason: "Anki didn't add the note",
                });
        });
        if (added.length === 0) continue;

        const cardIds = await anki<number[]>("findCards", {
            query: `nid:${added.map((a) => a.noteId).join(",")}`,
        });
        const cards = await anki<{ cardId: number; note: number }[]>(
            "cardsInfo",
            { cards: cardIds },
        );
        const cardOf = new Map(cards.map((c) => [c.note, c.cardId]));

        // One setDueDate per distinct number of days.
        const byDays = new Map<number, number[]>();
        for (const a of added) {
            const card = cardOf.get(a.noteId);
            if (card === undefined) continue;
            byDays.set(a.plan.dueInDays, [
                ...(byDays.get(a.plan.dueInDays) ?? []),
                card,
            ]);
        }
        await ankiMulti(
            [...byDays].map(([days, cards]) => ({
                action: "setDueDate",
                params: { cards, days: String(days) },
            })),
        );
        // After setDueDate, which resets the interval.
        await ankiMulti(
            added.map((a) => ({
                action: "setSpecificValueOfCard",
                params: {
                    card: cardOf.get(a.noteId),
                    keys: ["ivl", "factor", "reps", "lapses"],
                    newValues: [
                        a.plan.ivl,
                        a.plan.factor,
                        a.plan.reps,
                        a.plan.lapses,
                    ],
                    warning_check: true,
                },
            })),
        );

        const check = await anki<
            { cardId: number; note: number; type: number; interval: number }[]
        >("cardsInfo", { cards: cardIds });
        const state = new Map(check.map((c) => [c.note, c]));
        const bad: number[] = [];
        for (const a of added) {
            const card = state.get(a.noteId);
            if (card && card.type === 2 && card.interval === a.plan.ivl) {
                result.created++;
            } else {
                bad.push(a.noteId);
                result.failed.push({
                    title: a.item.title,
                    reason: "its scheduling didn't stick",
                });
            }
        }
        if (bad.length > 0)
            await anki("deleteNotes", { notes: bad }).catch(() => undefined);
    }
    onProgress?.(entries.length, entries.length);
    return result;
}
