/**
 * Stub cards: finding them and creating one for a Bunpro review.
 *
 * A new stub copies Bunpro's state: due on the
 * Anki day of Bunpro's next review; interval = the Bunpro stage's interval;
 * ease chosen so Anki's SM-2 → FSRS conversion gives the difficulty replayed
 * from Bunpro's pass/fail counts.
 */
import * as z from "@/schema";

import {
    anki,
    ankiMulti,
    ankiRpc,
    AnkiError,
    type Gone,
    isFound,
} from "./connect";
import { Fsrs6 } from "./fsrs";
import type { DeckConfig } from "./setup";
import { STATE_FIELD } from "./stub";
import {
    type Item,
    type ItemRef,
    itemKey,
    itemLink,
    type ReviewState,
} from "@/bunpro/items";
import { isReviewableType } from "@/bunpro/reviews";
import { MASTER_STAGE, stageDays, type StageRule } from "@/bunpro/stages";
import { type AnkiLink, type CardStats, dropAnswers } from "@/storage";
import { chunks } from "@/util";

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
    /** The days Anki picks the due day from, around dueInDays; null if exact. */
    dueRange: [number, number] | null;
    /** Replayed FSRS difficulty; null if the preset has no FSRS-6 parameters. */
    difficulty: number | null;
    neverAnswered: boolean;
    /**
     * At Master. A far-off next review makes the stub due about one
     * interval out; none at all ("never"), today.
     */
    mastered: boolean;
}

/**
 * Anki's today: when the next day starts (Anki's "Next day starts at" hour)
 * and today's day number, which cards' due days count in.
 */
export interface AnkiDay {
    nextDayAt: number;
    /**
     * AnkiConnect 26.12.25.0 or later says it. With an older one, null if no
     * review card near today gave it away (see lookUpDayNumber).
     */
    number: number | null;
}

/**
 * Today's day number as looked up, for an AnkiConnect older than 26.12.25.0;
 * kept until Anki's next day starts.
 */
let known: { number: number | null; until: number } | null = null;
let inFlight: Promise<AnkiDay> | null = null;

/** Anki's today. Callers in parallel share one lookup. */
export function ankiDay(): Promise<AnkiDay> {
    inFlight ??= (async () => {
        const { nextDayAt, dayNumber } = await ankiRpc<{
            nextDayAt: string;
            dayNumber?: unknown;
        }>("statistics.getToday");
        const until = Date.parse(nextDayAt);
        if (typeof dayNumber === "number" && Number.isInteger(dayNumber))
            return { nextDayAt: until, number: dayNumber };
        if (known?.until !== until)
            known = { number: await lookUpDayNumber(), until };
        return { nextDayAt: until, number: known.number };
    })().finally(() => {
        inFlight = null;
    });
    return inFlight;
}

/**
 * When Anki's day `dueDay` (a due day number) starts, as a time; null if
 * today's day number is unknown. Counted in calendar days from the next
 * rollover, so the hour stays right across daylight-saving changes.
 */
export function dayStarts(day: AnkiDay, dueDay: number): number | null {
    if (day.number === null) return null;
    const at = new Date(day.nextDayAt);
    at.setDate(at.getDate() + dueDay - day.number - 1);
    return at.getTime();
}

/** Anki's today for the Log: null if it can't be had, which must fail nothing. */
export const ankiDayOrNull = (): Promise<AnkiDay | null> =>
    ankiDay().catch((error: unknown) => {
        console.warn("[bunpro-fsrs] couldn't read Anki's day", error);
        return null;
    });

/**
 * Anki days from today to the one `time` falls in; 0 for today or earlier.
 * Counted in calendar days from the next rollover, like dayStarts.
 */
function ankiDaysUntil(day: AnkiDay, time: number): number {
    const at = new Date(day.nextDayAt);
    let days = 0;
    while (at.getTime() <= time) {
        days++;
        at.setDate(at.getDate() + 1);
    }
    return days;
}

/**
 * The days Anki's fuzz picks from around an interval, so that cards given the
 * same one don't all come back on one day (rslib scheduler/states/fuzz.rs).
 */
function fuzzRange(interval: number): [number, number] {
    const within = (start: number, end: number) =>
        Math.max(0, Math.min(interval, end) - start);
    const delta =
        interval < 2.5
            ? 0
            : 1 +
              0.15 * within(2.5, 7) +
              0.1 * within(7, 20) +
              0.05 * within(20, Infinity);
    return [Math.round(interval - delta), Math.round(interval + delta)];
}

export function planStub(
    review: ReviewState,
    preset: Pick<DeckConfig, "fsrsParams6" | "sm2Retention">,
    today: AnkiDay,
    /** The item type's SRS interval modifier (intervalModifier). */
    modifier: number,
    /** The stage rule: the interval is rounded the way it needs to give the stage back. */
    rule: StageRule,
    now = Date.now(),
): StubPlan {
    const ivl = stageDays(review.streak, modifier, rule);
    const reps = review.timesStudied;
    const lapses = countsOf(review).misses;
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

    // Due on the Anki day Bunpro's next review falls in, as Anki itself
    // schedules: a 3 AM review (daily Review Queueing Timing) before a 4 AM
    // rollover is due on the Anki day before.
    const next = review.nextReview ? Date.parse(review.nextReview) : now;
    let dueInDays = next <= now ? 0 : ankiDaysUntil(today, next);
    // Mastered items get a far-off next review; start Anki's schedule about one
    // interval out instead, spread as a deck can have over a thousand of them.
    let dueRange: [number, number] | null = null;
    if (mastered && dueInDays > ivl) {
        dueInDays = ivl;
        dueRange = fuzzRange(ivl);
    }

    return {
        ivl,
        factor,
        reps,
        lapses,
        dueInDays,
        dueRange,
        difficulty,
        neverAnswered: reps === 0,
        mastered,
    };
}

export type NoteFields = Record<string, { value: string } | undefined>;

/**
 * Bunpro's answer and miss counts for a review, as the stub last recorded
 * them. Stored in the stub's state field as versioned JSON in Bunpro's naming:
 * `{"v":1,"times_studied":14,"misses":1}`
 * (`misses` is worked out, see countsOf; Bunpro's own `review_misses` is a
 * different counter).
 */
export interface BridgeCounts {
    studied: number;
    misses: number;
}

/**
 * Bunpro's answer and miss counts. Bunpro gives no miss count, only accuracy,
 * truncated to a whole percent (4 of 6 shows 66): the misses are the one whole
 * number that fits, exact up to 100 answers (the epsilon absorbs float error).
 */
export const countsOf = (review: ReviewState): BridgeCounts => ({
    studied: review.timesStudied,
    misses: Math.floor(
        review.timesStudied * (1 - review.accuracy / 100) + 1e-9,
    ),
});

/** The newest state format this script reads and writes. */
const STATE_VERSION = 1;

const formatCounts = (c: BridgeCounts) =>
    JSON.stringify({
        v: STATE_VERSION,
        times_studied: c.studied,
        misses: c.misses,
    });

const count = z.number().check(z.int(), z.nonnegative());
const StoredCounts = z.object({
    v: z.literal(STATE_VERSION),
    times_studied: count,
    misses: count,
});

const StoredVersion = z.object({ v: z.number().check(z.int()) });

/** What a stub's state field holds. */
type StubState =
    | { kind: "counts"; counts: BridgeCounts }
    /** Written by a newer version of this script: leave it alone. */
    | { kind: "newer" }
    /** Empty or unreadable (e.g. edited by hand). */
    | { kind: "unreadable" };

/**
 * Needs `v`: a state without one (written before 1.0) is
 * unreadable. An unreadable state is not a newer one: syncing then records
 * Bunpro's counts without answering anything.
 */
function parseStubState(text: string): StubState {
    let raw: unknown;
    try {
        // Anki fields are HTML; the editor may have escaped the quotes.
        raw = JSON.parse(text.replaceAll("&quot;", '"'));
    } catch {
        return { kind: "unreadable" };
    }
    const version = StoredVersion.safeParse(raw);
    if (!version.success) return { kind: "unreadable" };
    // Checked before the rest: a newer script may have changed the shape.
    if (version.data.v > STATE_VERSION) return { kind: "newer" };
    const parsed = StoredCounts.safeParse(raw);
    if (!parsed.success) return { kind: "unreadable" };
    return {
        kind: "counts",
        counts: {
            studied: parsed.data.times_studied,
            misses: parsed.data.misses,
        },
    };
}

/** Which Bunpro review and item a stub note stands for. */
export function stubFields(fields: NoteFields) {
    const field = (name: string) => fields[name]?.value.trim() ?? "";
    const state = parseStubState(field(STATE_FIELD));
    const type = field("ReviewableType");
    const id = Number(field("ReviewableId"));
    return {
        reviewId: Number(field("ReviewId")),
        /** Null if the note doesn't name a Bunpro item (edited by hand?). */
        item:
            isReviewableType(type) && Number.isInteger(id)
                ? { type, id }
                : null,
        name: field("Name"),
        /** Null if never recorded, unreadable, or `newer`. */
        counts: state.kind === "counts" ? state.counts : null,
        /** The state was written by a newer version of this script: don't touch the stub. */
        newer: state.kind === "newer",
    };
}

/** Records Bunpro's counts on the stub. */
export async function writeCounts(
    noteId: number,
    counts: BridgeCounts,
): Promise<void> {
    await anki("updateNoteFields", {
        note: { id: noteId, fields: { [STATE_FIELD]: formatCounts(counts) } },
    });
}

/** A stub card, as Anki has it now. */
export interface Stub extends ReturnType<typeof stubFields> {
    noteId: number;
    cardId: number;
    /** Anki's queue: 0 new, 1 an intraday step, 2 review, 3 interday step, < 0 suspended or buried. */
    queue: number;
    /** Anki's card type: 0 new, 1 learning, 2 review, 3 relearning, whatever the queue. */
    cardType: number;
    /** A day number, or epoch seconds for an intraday step (queue 1). */
    due: number;
    /** Anki's interval in days. */
    interval: number;
    reps: number;
    lapses: number;
    /** Ease in permille. */
    factor: number;
    /** False if the note type has no BridgeState field (made before 1.0, or before 0.1.4). */
    stateField: boolean;
}

/** The stub cards with these IDs (cardsInfo includes the note's fields). */
export async function readStubs(cardIds: number[]): Promise<Stub[]> {
    const stubs: Stub[] = [];
    for (const cards of chunks(cardIds, 500)) {
        const info = await anki<
            (
                | {
                      cardId: number;
                      note: number;
                      fields: NoteFields;
                      queue: number;
                      type: number;
                      due: number;
                      interval: number;
                      reps: number;
                      lapses: number;
                      factor: number;
                  }
                | Gone
            )[]
        >("cardsInfo", { cards });
        // A card deleted since it was found comes back empty.
        for (const card of info.filter(isFound))
            stubs.push({
                ...stubFields(card.fields),
                noteId: card.note,
                cardId: card.cardId,
                queue: card.queue,
                cardType: card.type,
                due: card.due,
                interval: card.interval,
                reps: card.reps,
                lapses: card.lapses,
                factor: card.factor,
                stateField: STATE_FIELD in card.fields,
            });
    }
    return stubs;
}

/** The stub cards of these notes. */
export async function readNoteStubs(noteIds: number[]): Promise<Stub[]> {
    const cards: number[] = [];
    for (const notes of chunks(noteIds, 500))
        cards.push(
            ...(await anki<number[]>("findCards", {
                query: `nid:${notes.join(",")}`,
            })),
        );
    return readStubs(cards);
}

/** The card's numbers as the Log keeps them, from a stub read with cardsInfo. */
export function cardStatsOf(stub: Stub, today: AnkiDay | null): CardStats {
    // `due` is a place in the queue for a new card; otherwise a day number, or
    // epoch seconds for an intraday step, which stays so if it's suspended.
    let due: number | null = null;
    if (stub.cardType !== 0) {
        if (stub.due > 1e9) due = stub.due * 1000;
        else if (today) due = dayStarts(today, stub.due);
    }
    return {
        cardId: stub.cardId,
        type: ["new", "learning", "review"][stub.cardType] ?? "relearning",
        queue: stub.queue,
        interval: stub.interval,
        ease: stub.factor,
        reps: stub.reps,
        lapses: stub.lapses,
        due,
        // cardsInfo doesn't give FSRS's.
        memory: null,
    };
}

/** The first stub card matching `query` (within the linked note type). */
async function findStubCard(
    link: AnkiLink,
    query: string,
): Promise<Stub | null> {
    const cards = await anki<number[]>("findCards", {
        query: `mid:${link.noteTypeId} ${query}`,
    });
    const [cardId] = cards;
    if (cardId === undefined) return null;
    return (await readStubs([cardId])).at(0) ?? null;
}

/** The stub for an item, if there is one. */
export const findStub = (link: AnkiLink, item: ItemRef) =>
    findStubCard(
        link,
        `"ReviewableType:${item.type}" "ReviewableId:${item.id}"`,
    );

/** Items per search: its query lists them all. */
const ITEMS_PER_SEARCH = 50;

/**
 * The review IDs of these items' stubs that aren't due in Anki (suspended
 * and buried ones aren't, so they're included). Not those in a (re)learning
 * step: Bunpro keeps them due until Anki's step is, so they'd be looked at
 * every minute for nothing.
 */
export async function idleReviewIds(
    link: AnkiLink,
    items: ItemRef[],
): Promise<number[]> {
    const ids: number[] = [];
    for (const some of chunks(items, ITEMS_PER_SEARCH)) {
        const pairs = some
            .map((i) => `("ReviewableType:${i.type}" "ReviewableId:${i.id}")`)
            .join(" OR ");
        const cards = await anki<number[]>("findCards", {
            query: `mid:${link.noteTypeId} -is:due -is:learn (${pairs})`,
        });
        for (const stub of await readStubs(cards)) ids.push(stub.reviewId);
    }
    return ids;
}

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
        [STATE_FIELD]: formatCounts(countsOf(review)),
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
    if (cardId === undefined)
        throw new Error(`Anki made note ${noteId} without a card.`);
    return { noteId, cardId };
}

/** Creates one stub as createStubs does; throws if it already has one or it fails. */
export async function createStub(
    link: AnkiLink,
    entry: StubEntry,
): Promise<MadeStub[]> {
    if (await findStub(link, entry.item))
        throw new AnkiError(`"${entry.item.title}" already has a stub.`);
    const { made, failed } = await createStubs(link, [entry]);
    if (failed[0])
        throw new AnkiError(`Couldn't create the stub: ${failed[0].reason}.`);
    return made;
}

/** The preset's FSRS-6 model; null without a full set of parameters. */
function presetFsrs(
    preset: Pick<DeckConfig, "fsrsParams6" | "sm2Retention">,
): Fsrs6 | null {
    const params = Array.isArray(preset.fsrsParams6) ? preset.fsrsParams6 : [];
    return params.length === 21
        ? new Fsrs6(params, preset.sm2Retention ?? 0.9)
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
    stub: Stub,
    preset: Pick<DeckConfig, "fsrsParams6" | "sm2Retention">,
): Promise<StubStatus> {
    const [{ scheduling: s }, today] = await Promise.all([
        ankiRpc<CardRecord>("cards.get", { id: String(stub.cardId) }),
        ankiDay(),
    ]);
    const dueInDays =
        s.due?.kind === "day" &&
        s.due.day !== undefined &&
        today.number !== null
            ? s.due.day - today.number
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

/**
 * Today's day number, for an AnkiConnect older than 26.12.25.0: it reports due
 * days as day numbers but not today's; `prop:due` searches count from today. One batch finds a review
 * card due at a known offset, one read gives its day number.
 */
async function lookUpDayNumber(): Promise<number | null> {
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
        for (const [index, k] of offsets.entries()) {
            const card = found[index]?.at(0);
            if (card === undefined) continue;
            const { scheduling } = await ankiRpc<CardRecord>("cards.get", {
                id: String(card),
            });
            if (
                scheduling.due?.kind === "day" &&
                scheduling.due.day !== undefined
            )
                return scheduling.due.day - k;
        }
    }
    return null;
}

/**
 * Answers the stub as Anki's own reviewer would (AnkiConnect `answerCards`).
 * False if Anki refused: card suspended, buried, or open in Anki's reviewer.
 */
export async function answerStub(
    cardId: number,
    ease: 1 | 3,
): Promise<boolean> {
    const [ok] = await answerCards(cardId, ease);
    return ok === true;
}

/**
 * With a deck's study screen open, Anki accepts an answer only for the card
 * at the front of its study queues, and fails any other with "not at top of
 * queue" (rslib scheduler/queue/mod.rs). A failed operation clears the
 * queues (rslib collection/transact.rs) and rolls the answer back, so the
 * same answer sent again at once is taken.
 */
async function answerCards(cardId: number, ease: 1 | 3) {
    const answers = [{ cardId, ease }];
    try {
        return await anki<boolean[]>("answerCards", { answers });
    } catch (error) {
        if (
            !(error instanceof AnkiError) ||
            !error.message.includes("not at top of queue")
        )
            throw error;
        return await anki<boolean[]>("answerCards", { answers });
    }
}

/**
 * How many answers Anki has taken for the card since `at` (ms). Each answer
 * adds a review-log row whose ID is the time Anki took it (AnkiConnect
 * `getReviewsOfCards`, keyed by card ID), on the clock of this machine. Rows
 * with ease 0 aren't answers (Anki logs a manual reschedule that way).
 */
export async function countReviewsSince(
    cardId: number,
    at: number,
): Promise<number> {
    const reviews = await anki<Record<string, { id: number; ease: number }[]>>(
        "getReviewsOfCards",
        { cards: [cardId] },
    );
    return Object.values(reviews)
        .flat()
        .filter((review) => review.id >= at && review.ease > 0).length;
}

/** One row of a card's review log: `id` is when Anki took the answer (ms). */
export interface ReviewRow {
    id: number;
    ease: number;
}

/**
 * The eases of the card's review-log rows from `since` (ms) on, oldest first
 * (by row ID).
 */
export async function reviewEases(
    cardId: number,
    since = 0,
): Promise<number[]> {
    return (await reviewRows(cardId))
        .filter((row) => row.id >= since)
        .sort((a, b) => a.id - b.id)
        .map((row) => row.ease);
}

/**
 * The Agains at the end of `eases` (oldest first), up to the first other one
 * (ease 0, a reset or reschedule, starts over). Every closed attempt ends
 * with Good: a passed wrap-up, a found [Again, Good], a lesson's final answer.
 * So these are the misses of the attempt Bunpro hasn't closed yet.
 */
export function trailingAgains(eases: readonly number[]): number {
    let agains = 0;
    for (let i = eases.length - 1; i >= 0 && eases[i] === 1; i--) agains++;
    return agains;
}

/**
 * The answers Anki already has since `since` (ms), from the card's review-log
 * rows: `goods` are the Goods (each closed Bunpro answer ends in one), and
 * `missedGoods` those directly preceded by an Again, so they were misses.
 * `open` is the Agains at the end (see trailingAgains), counting only these
 * rows. Rows before `since` and ease 0 rows (a reset or reschedule) don't count
 * as answers; the rows may come in any order.
 */
export function answersSince(
    rows: readonly ReviewRow[],
    since: number,
): { goods: number; missedGoods: number; open: number } {
    const eases = rows
        .filter((row) => row.id >= since)
        .sort((a, b) => a.id - b.id)
        .map((row) => row.ease);
    let goods = 0;
    let missedGoods = 0;
    eases.forEach((ease, i) => {
        if (ease <= 1) return;
        goods++;
        if (eases[i - 1] === 1) missedGoods++;
    });
    return { goods, missedGoods, open: trailingAgains(eases) };
}

/** The review-log rows of the card (AnkiConnect `getReviewsOfCards`), in no set order. */
export const reviewRows = async (cardId: number): Promise<ReviewRow[]> =>
    Object.values(
        await anki<Record<string, ReviewRow[]>>("getReviewsOfCards", {
            cards: [cardId],
        }),
    ).flat();

/** The Agains Anki has for the attempt Bunpro hasn't closed yet. */
export const openMisses = async (cardId: number): Promise<number> =>
    trailingAgains(await reviewEases(cardId));

/**
 * Which of the cards have any review-log row at all, ease 0 included (Anki logs
 * a manual reschedule, setDueDate, that way). A card added but never scheduled
 * has none: it tells a stub orphaned at creation from one reset in Anki.
 */
export async function cardsWithReviews(
    cardIds: number[],
): Promise<Set<number>> {
    const reviews = await anki<Record<string, unknown[]>>("getReviewsOfCards", {
        cards: cardIds,
    });
    return new Set(
        Object.entries(reviews)
            .filter(([, rows]) => rows.length > 0)
            .map(([cardId]) => Number(cardId)),
    );
}

/** The card's numbers as they are now (cards.get, which has no queue). */
export async function cardState(cardId: number): Promise<CardStats> {
    const reading = ankiRpc<CardRecord>("cards.get", { id: String(cardId) });
    const day = ankiDayOrNull();
    // Both are waited for even if one fails: a day lookup left running would
    // read its card after an answer moved it, and take a wrong day number.
    await Promise.allSettled([reading, day]);
    const [{ scheduling: s }, today] = await Promise.all([reading, day]);
    let due: number | null = null;
    if (s.due?.kind === "day" && s.due.day !== undefined)
        due = today && dayStarts(today, s.due.day);
    else if (s.due?.kind === "timestamp" && s.due.at)
        due = Date.parse(s.due.at);
    return {
        cardId,
        type: s.type,
        queue: null,
        interval: s.intervalDays,
        ease: s.sm2EasePermille,
        reps: s.repetitions,
        lapses: s.lapses,
        due,
        memory: s.fsrsMemory
            ? {
                  stability: s.fsrsMemory.stabilityDays,
                  difficulty: s.fsrsMemory.difficulty,
              }
            : null,
    };
}

export interface StubNote {
    noteId: number;
    reviewId: number;
    /** Null if the note names none (see stubFields). */
    item: ItemRef | null;
}

/** Every item that has a stub, by "GrammarPoint:12" key (one lookup for the whole note type). */
export async function bridgedItems(
    link: AnkiLink,
): Promise<Map<string, StubNote>> {
    const stubs = new Map<string, StubNote>();
    for (const notes of chunks(await stubNoteIds(link), 500)) {
        const info = await anki<
            ({ noteId: number; fields: NoteFields } | Gone)[]
        >("notesInfo", { notes });
        // A note deleted since it was found comes back empty.
        for (const note of info.filter(isFound)) {
            const { item, reviewId } = stubFields(note.fields);
            if (item)
                stubs.set(itemKey(item), {
                    noteId: note.noteId,
                    reviewId,
                    item,
                });
        }
    }
    return stubs;
}

/** Every note of the linked stub note type. */
const stubNoteIds = (link: AnkiLink) =>
    anki<number[]>("findNotes", { query: `mid:${link.noteTypeId}` });

async function deleteNotes(noteIds: number[]): Promise<void> {
    for (const notes of chunks(noteIds, 500))
        await anki("deleteNotes", { notes });
}

/**
 * Unbridges: deletes the stubs (their Anki review history goes with them) and
 * drops answers still waiting for them. The Bunpro items keep their current
 * stage and next review, so Bunpro takes over from Anki's last due date.
 */
export async function deleteStubs(stubs: StubNote[]): Promise<void> {
    await deleteNotes(stubs.map((s) => s.noteId));
    await dropAnswers(new Set(stubs.map((s) => s.reviewId)));
}

export interface StubEntry {
    item: Item;
    review: ReviewState;
    plan: StubPlan;
}

/** A new stub: the review it copies and its card, read back. */
export interface MadeStub {
    review: ReviewState;
    card: Stub;
}

export interface BulkResult {
    created: number;
    made: MadeStub[];
    failed: { title: string; reason: string; review: ReviewState }[];
}

/**
 * Creates a batch of stubs, in a handful of AnkiConnect requests: add the
 * notes, set the due dates and scheduling values, read them back. A stub whose
 * values didn't stick is deleted and reported; the rest are kept. If a request
 * fails midway, the new notes are deleted before the error is passed on.
 * Callers skip items that already have a stub.
 */
export async function createStubs(
    link: AnkiLink,
    batch: StubEntry[],
): Promise<BulkResult> {
    const names = await linkNames(link);
    const result: BulkResult = { created: 0, made: [], failed: [] };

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
                review: entry.review,
            });
    });
    if (added.length === 0) return result;

    try {
        const cards = await scheduleStubs(added);
        const bad: number[] = [];
        for (const a of added) {
            const card = cards.get(a.noteId);
            if (card) {
                result.created++;
                result.made.push({ review: a.review, card });
            } else {
                bad.push(a.noteId);
                result.failed.push({
                    title: a.item.title,
                    reason: "its scheduling didn't stick",
                    review: a.review,
                });
            }
        }
        if (bad.length > 0) await deleteNotes(bad).catch(() => undefined);
    } catch (error) {
        await deleteNotes(added.map((a) => a.noteId)).catch(() => undefined);
        throw error;
    }
    return result;
}

/** Sets new stubs' due dates and values; returns, by note, the cards they stuck on. */
async function scheduleStubs(
    added: (StubEntry & { noteId: number })[],
): Promise<Map<number, Stub>> {
    const cardIds = await anki<number[]>("findCards", {
        query: `nid:${added.map((a) => a.noteId).join(",")}`,
    });
    const cards = await anki<{ cardId: number; note: number }[]>("cardsInfo", {
        cards: cardIds,
    });
    const cardOf = new Map(cards.map((c) => [c.note, c.cardId]));

    // One setDueDate per distinct value: a number of days, or a "from-to" range
    // Anki picks a day from for each card.
    const byDays = new Map<string, number[]>();
    for (const a of added) {
        const card = cardOf.get(a.noteId);
        if (card === undefined) continue;
        const days = a.plan.dueRange?.join("-") ?? String(a.plan.dueInDays);
        byDays.set(days, [...(byDays.get(days) ?? []), card]);
    }
    await ankiMulti(
        [...byDays].map(([days, cards]) => ({
            action: "setDueDate",
            params: { cards, days },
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

    const check = await readStubs(cardIds);
    const state = new Map(check.map((c) => [c.noteId, c]));
    return new Map(
        added.flatMap((a) => {
            const card = state.get(a.noteId);
            return card?.cardType === 2 && card.interval === a.plan.ivl
                ? [[a.noteId, card] as const]
                : [];
        }),
    );
}
