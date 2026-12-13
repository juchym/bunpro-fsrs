/**
 * Stub cards: finding them and creating one for a Bunpro review.
 *
 * A new stub copies Bunpro's state: due on the
 * Anki day of Bunpro's next review; interval = the Bunpro stage's interval;
 * ease chosen so Anki's SM-2 → FSRS conversion gives the difficulty replayed
 * from Bunpro's pass/fail counts.
 */
import { z } from "zod/mini";

import { anki, ankiMulti, ankiRpc, AnkiError } from "./connect";
import { Fsrs6 } from "./fsrs";
import type { DeckConfig } from "./setup";
import { COUNTS_FIELD } from "./stub";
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

/**
 * When Anki's day `date` ("YYYY-MM-DD") starts: that date at Anki's "Next day
 * starts at" hour (read from Anki's next rollover), in local time.
 */
export async function ankiDayStart(date: string): Promise<number> {
    const { nextDayAt } = await ankiRpc<{ nextDayAt: string }>(
        "statistics.getToday",
    );
    const rollover = new Date(nextDayAt);
    const [y, m, d] = date.split("-").map(Number);
    return new Date(
        y,
        m - 1,
        d,
        rollover.getHours(),
        rollover.getMinutes(),
    ).getTime();
}

/** A time's calendar date in the browser's (the user's) time zone. */
function localDate(time: number): string {
    const d = new Date(time);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Whole days from one calendar date to another. */
const daysBetween = (from: string, to: string) =>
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

    const fsrs = presetFsrs(preset);
    let difficulty: number | null = null;
    let factor = DEFAULT_FACTOR;
    if (fsrs) {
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

export type NoteFields = Record<string, { value: string } | undefined>;

/**
 * Bunpro's answer and miss counts for a review, as the stub last recorded
 * them. Stored in the stub's field as JSON in Bunpro's naming:
 * `{"times_studied":14,"misses":1,"forwarded_at":"2026-12-12T17:31:33.993Z"}`
 * (`misses` is worked out, see countsOf; Bunpro's own `review_misses` is a
 * different counter).
 */
export interface BunproCounts {
    studied: number;
    misses: number;
    /**
     * When the last answer given in this browser and sent to the stub was
     * captured (ms since epoch). Kept in Anki, so every tab and page load sees
     * it at once: an answer captured no later than this has gone through.
     */
    forwardedAt?: number;
}

/**
 * Bunpro's answer and miss counts. Bunpro gives no miss count, only accuracy,
 * truncated to a whole percent (4 of 6 shows 66): the misses are the one whole
 * number that fits, exact up to 100 answers (the epsilon absorbs float error).
 */
export const countsOf = (review: ReviewState): BunproCounts => ({
    studied: review.timesStudied,
    misses: Math.floor(
        review.timesStudied * (1 - review.accuracy / 100) + 1e-9,
    ),
});

const formatCounts = (c: BunproCounts) =>
    JSON.stringify({
        times_studied: c.studied,
        misses: c.misses,
        ...(c.forwardedAt
            ? { forwarded_at: new Date(c.forwardedAt).toISOString() }
            : {}),
    });

const count = z.number().check(z.int(), z.nonnegative());
const StoredCounts = z.object({
    times_studied: count,
    misses: count,
    /** ISO 8601 in UTC, to the millisecond: readable in Anki and exact both ways. */
    forwarded_at: z.optional(z.iso.datetime()),
});

/**
 * Null if empty or unreadable (edited by hand, or 0.1.4's "14/1" form):
 * syncing then records Bunpro's counts without answering anything.
 */
function parseCounts(text: string): BunproCounts | null {
    let raw: unknown;
    try {
        // Anki fields are HTML; the editor may have escaped the quotes.
        raw = JSON.parse(text.replaceAll("&quot;", '"'));
    } catch {
        return null;
    }
    const parsed = StoredCounts.safeParse(raw);
    if (!parsed.success) return null;
    const counts: BunproCounts = {
        studied: parsed.data.times_studied,
        misses: parsed.data.misses,
    };
    if (parsed.data.forwarded_at)
        counts.forwardedAt = Date.parse(parsed.data.forwarded_at);
    return counts;
}

/** Which Bunpro review and item a stub note stands for. */
export function stubFields(fields: NoteFields) {
    const field = (name: string) => fields[name]?.value.trim() ?? "";
    return {
        reviewId: Number(field("ReviewId")),
        reviewableType: field("ReviewableType"),
        reviewableId: Number(field("ReviewableId")),
        name: field("Name"),
        /** Null if never recorded (or the note type has no counts field yet). */
        counts: parseCounts(field(COUNTS_FIELD)),
    };
}

/** Records Bunpro's counts on the stub (a no-op without the counts field). */
export async function writeCounts(
    noteId: number,
    counts: BunproCounts,
): Promise<void> {
    await anki("updateNoteFields", {
        note: { id: noteId, fields: { [COUNTS_FIELD]: formatCounts(counts) } },
    });
}

const countsField = new Map<number, Promise<boolean>>();

/** Whether the linked note type has the counts field (older ones don't); once found, not asked again. */
export function hasCountsField(link: AnkiLink): Promise<boolean> {
    let known = countsField.get(link.noteTypeId);
    if (!known) {
        known = (async () => {
            const modelName = await anki<string>("modelNameFromId", {
                modelId: link.noteTypeId,
            });
            const fields = await anki<string[]>("modelFieldNames", {
                modelName,
            });
            return fields.includes(COUNTS_FIELD);
        })();
        // Only "it has the field" is kept: it may be added from another tab.
        known.then(
            (has) => has || countsField.delete(link.noteTypeId),
            () => countsField.delete(link.noteTypeId),
        );
        countsField.set(link.noteTypeId, known);
    }
    return known;
}

/** Adds the counts field to the linked note type (Anki then needs a full sync). */
export async function addCountsField(link: AnkiLink): Promise<void> {
    const modelName = await anki<string>("modelNameFromId", {
        modelId: link.noteTypeId,
    });
    await anki("modelFieldAdd", { modelName, fieldName: COUNTS_FIELD });
    countsField.delete(link.noteTypeId);
}

export interface StubInfo extends ReturnType<typeof stubFields> {
    noteId: number;
    cardId: number;
    /** Anki's interval in days. */
    interval: number;
    type: number;
    queue: number;
}

/** The first stub card matching `query` (within the linked note type). */
async function findStubCard(
    link: AnkiLink,
    query: string,
): Promise<StubInfo | null> {
    const cards = await anki<number[]>("findCards", {
        query: `mid:${link.noteTypeId} ${query}`,
    });
    if (cards.length === 0) return null;
    // cardsInfo includes the note's fields: one request instead of notesInfo + cardsInfo.
    const [card] = await anki<
        {
            cardId: number;
            note: number;
            fields: NoteFields;
            interval: number;
            type: number;
            queue: number;
        }[]
    >("cardsInfo", { cards: [cards[0]] });
    return {
        ...stubFields(card.fields),
        noteId: card.note,
        cardId: card.cardId,
        interval: card.interval,
        type: card.type,
        queue: card.queue,
    };
}

/** The stub for an item, if there is one. */
export const findStub = (link: AnkiLink, item: Item) =>
    findStubCard(
        link,
        `"ReviewableType:${item.type}" "ReviewableId:${item.id}"`,
    );

/** The stub for a Bunpro review ID, by its ReviewId field. */
export const findStubByReviewId = (link: AnkiLink, reviewId: number) =>
    findStubCard(link, `"ReviewId:${reviewId}"`);

/** "suspended" or "buried" if Anki won't take answers for a card in `queue`. */
export function blockedBy(queue: number): "suspended" | "buried" | null {
    // Anki's queues: -1 suspended, -2 buried by a sibling, -3 buried by hand.
    if (queue === -1) return "suspended";
    if (queue === -2 || queue === -3) return "buried";
    return null;
}

/** Reads what the plan needs from the linked deck's preset. */
export async function readLinkedPreset(link: AnkiLink) {
    const deckName = await anki<string>("deckNameFromId", {
        deckId: link.deckId,
    });
    const config = await anki<DeckConfig>("getDeckConfig", { deck: deckName });
    return { deckName, config };
}

/** The linked deck's and note type's current names. */
async function linkNames(link: AnkiLink) {
    const [deckName, modelName] = await ankiMulti<string>([
        { action: "deckNameFromId", params: { deckId: link.deckId } },
        { action: "modelNameFromId", params: { modelId: link.noteTypeId } },
    ]);
    if (!deckName || !modelName)
        throw new AnkiError(
            "The linked deck or note type is gone from Anki. Open Settings to link again.",
        );
    return { deckName, modelName };
}

/** `addNote`'s note for a stub. */
const stubNote = (
    names: { deckName: string; modelName: string },
    item: Item,
    review: ReviewState,
) => ({
    ...names,
    fields: {
        ReviewId: String(review.id),
        ReviewableType: item.type,
        ReviewableId: String(item.id),
        Name: item.title,
        Link: itemLink(item),
        [COUNTS_FIELD]: formatCounts(countsOf(review)),
    },
    options: { allowDuplicate: true },
    tags: ["bunpro-fsrs"],
});

/** Adds a stub note (a new card) for the review; returns its note and card. */
export async function addStubNote(
    link: AnkiLink,
    item: Item,
    review: ReviewState,
): Promise<{ noteId: number; cardId: number }> {
    const noteId = await anki<number>("addNote", {
        note: stubNote(await linkNames(link), item, review),
    });
    const [cardId] = await anki<number[]>("findCards", {
        query: `nid:${noteId}`,
    });
    return { noteId, cardId };
}

/** Creates one stub as createStubs does; throws if it already has one or it fails. */
export async function createStub(
    link: AnkiLink,
    entry: StubEntry,
): Promise<void> {
    if (await findStub(link, entry.item))
        throw new AnkiError(`"${entry.item.title}" already has a stub.`);
    const { failed } = await createStubs(link, [entry]);
    if (failed[0])
        throw new AnkiError(`Couldn't create the stub: ${failed[0].reason}.`);
}

/** The preset's FSRS-6 model; null without a full set of parameters. */
function presetFsrs(
    preset: Pick<DeckConfig, "fsrsParams6" | "sm2Retention">,
): Fsrs6 | null {
    const params = Array.isArray(preset.fsrsParams6) ? preset.fsrsParams6 : [];
    return params.length === 21
        ? new Fsrs6(params, Number(preset.sm2Retention ?? 0.9))
        : null;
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

    const fsrs = presetFsrs(preset);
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

/** When Anki next wants a stub: a day (review) or a time ((re)learning step). */
export type AnkiDue =
    { kind: "day"; date: string } | { kind: "time"; at: number };

/**
 * The date of Anki's day `day` (a card's due day number), given today's day
 * number and date; null if the day number is unknown.
 */
export const dueOnDay = (
    day: number,
    dayNumber: number | null,
    today: string,
): AnkiDue | null =>
    dayNumber === null
        ? null
        : { kind: "day", date: addDays(today, day - dayNumber) };

/** A card's state after an answer, and Anki's today ("2026-12-11"). */
export async function cardState(cardId: number): Promise<{
    /** "learning", "review", "relearning", … as Anki reports it. */
    type: string;
    interval: number;
    /** Null if Anki's day number couldn't be found. */
    due: AnkiDue | null;
    today: string;
}> {
    const [{ scheduling: s }, number, today] = await Promise.all([
        ankiRpc<CardRecord>("cards.get", { id: String(cardId) }),
        ankiDayNumber(),
        ankiToday(),
    ]);
    let due: AnkiDue | null = null;
    if (s.due?.kind === "day" && s.due.day !== undefined)
        due = dueOnDay(s.due.day, number, today);
    else if (s.due?.kind === "timestamp" && s.due.at)
        due = { kind: "time", at: Date.parse(s.due.at) };
    return { type: s.type, interval: s.intervalDays, due, today };
}

export interface StubNote {
    noteId: number;
    reviewId: number;
}

/** Every item that has a stub, by "GrammarPoint:12" key (one lookup for the whole note type). */
export async function bridgedItems(
    link: AnkiLink,
): Promise<Map<string, StubNote>> {
    const stubs = new Map<string, StubNote>();
    for (const notes of chunks(await stubNoteIds(link), 500)) {
        const info = await anki<{ noteId: number; fields: NoteFields }[]>(
            "notesInfo",
            { notes },
        );
        for (const note of info) {
            const f = stubFields(note.fields);
            if (f.reviewableType && f.reviewableId)
                stubs.set(`${f.reviewableType}:${f.reviewableId}`, {
                    noteId: note.noteId,
                    reviewId: f.reviewId,
                });
        }
    }
    return stubs;
}

/** `list` in slices of `size`. */
export function chunks<T>(list: readonly T[], size: number): T[][] {
    const out: T[][] = [];
    for (let i = 0; i < list.length; i += size)
        out.push(list.slice(i, i + size));
    return out;
}

/** Every note of the linked stub note type. */
const stubNoteIds = (link: AnkiLink) =>
    anki<number[]>("findNotes", { query: `mid:${link.noteTypeId}` });

async function deleteNotes(noteIds: number[]): Promise<void> {
    for (const notes of chunks(noteIds, 500))
        await anki("deleteNotes", { notes });
}

/** How many stubs the linked note type has. */
export const countStubs = async (link: AnkiLink) =>
    (await stubNoteIds(link)).length;

/**
 * Unbridges: deletes the stubs (their Anki review history goes with them) and
 * drops answers still waiting for them. The Bunpro items keep their current
 * stage and next review, so Bunpro takes over from Anki's last due date.
 */
export async function deleteStubs(stubs: StubNote[]): Promise<void> {
    await deleteNotes(stubs.map((s) => s.noteId));
    dropPending(new Set(stubs.map((s) => s.reviewId)));
}

/** Deletes every note of the linked stub note type. */
export const deleteAllStubs = async (link: AnkiLink) =>
    deleteNotes(await stubNoteIds(link));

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
 * Creates stubs, BULK_BATCH at a time: add the notes, set the due dates and
 * scheduling values, read them back. A stub whose values didn't stick is
 * deleted and reported; the rest are kept. If a request fails midway, the
 * batch's new notes are deleted before the error is passed on. Callers skip
 * items that already have a stub.
 */
export async function createStubs(
    link: AnkiLink,
    entries: StubEntry[],
    onProgress?: (done: number, total: number) => void,
): Promise<BulkResult> {
    const names = await linkNames(link);
    const result: BulkResult = { created: 0, failed: [] };

    for (const [n, batch] of chunks(entries, BULK_BATCH).entries()) {
        onProgress?.(n * BULK_BATCH, entries.length);
        const noteIds = await ankiMulti<number>(
            batch.map(({ item, review }) => ({
                action: "addNote",
                params: { note: stubNote(names, item, review) },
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

        try {
            const bad = await scheduleStubs(added);
            for (const a of added) {
                if (!bad.has(a.noteId)) result.created++;
                else
                    result.failed.push({
                        title: a.item.title,
                        reason: "its scheduling didn't stick",
                    });
            }
            if (bad.size > 0)
                await deleteNotes([...bad]).catch(() => undefined);
        } catch (error) {
            await deleteNotes(added.map((a) => a.noteId)).catch(
                () => undefined,
            );
            throw error;
        }
    }
    onProgress?.(entries.length, entries.length);
    return result;
}

/** Sets new stubs' due dates and values; returns the notes whose values didn't stick. */
async function scheduleStubs(
    added: (StubEntry & { noteId: number })[],
): Promise<Set<number>> {
    const cardIds = await anki<number[]>("findCards", {
        query: `nid:${added.map((a) => a.noteId).join(",")}`,
    });
    const cards = await anki<{ cardId: number; note: number }[]>("cardsInfo", {
        cards: cardIds,
    });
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
    // After setDueDate, which resets the interval. warning_check is required
    // for ivl/factor; values must be integers.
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
    return new Set(
        added
            .filter((a) => {
                const card = state.get(a.noteId);
                return !card || card.type !== 2 || card.interval !== a.plan.ivl;
            })
            .map((a) => a.noteId),
    );
}
