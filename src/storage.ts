/** Script settings in Tampermonkey's storage. Anki stays the source of truth. */
import * as z from "@/schema";
import { GM_deleteValue, GM_getValue, GM_listValues, GM_setValue } from "$";

import { REVIEWABLE_TYPES } from "@/bunpro/reviews";

/** The stored value under `key` if it matches `schema`, else `fallback`. */
function load<S extends z.ZodMiniType, F>(
    key: string,
    schema: S,
    fallback: F,
): z.infer<S> | F {
    const parsed = schema.safeParse(GM_getValue<unknown>(key, null));
    return parsed.success ? parsed.data : fallback;
}

const AnkiLinkSchema = z.object({
    deckId: z.number(),
    deckName: z.string(),
    noteTypeId: z.number(),
    noteTypeName: z.string(),
    linkedAt: z.string(),
    /** The Bunpro account the stubs belong to (missing in links before 0.1.3). */
    bunproUserId: z.optional(z.number()),
    bunproUsername: z.optional(z.string()),
});
export type AnkiLink = z.infer<typeof AnkiLinkSchema>;

const LINK_KEY = "ankiLink";

export const loadLink = (): AnkiLink | null =>
    load(LINK_KEY, AnkiLinkSchema, null);

/** Dispatched on `window` when a link is saved or removed, so open panels can reload. */
const LINK_EVENT = "bunpro-fsrs:linked";

/** Saves the link; `quiet` skips telling open panels (nothing they show changed). */
export function saveLink(link: AnkiLink, { quiet = false } = {}): void {
    GM_setValue(LINK_KEY, link);
    if (!quiet) window.dispatchEvent(new Event(LINK_EVENT));
}

/** Unlink: forget the deck and any answers still waiting for it. */
export function clearLink(): void {
    GM_setValue(LINK_KEY, null);
    clearAnswers();
    clearSendings();
    window.dispatchEvent(new Event(LINK_EVENT));
}

/** Calls `onChange` whenever a link is saved or removed in this tab; returns the unsubscribe. */
export function onLinkChanged(onChange: () => void): () => void {
    window.addEventListener(LINK_EVENT, onChange);
    return () => window.removeEventListener(LINK_EVENT, onChange);
}

/** A lesson item and its quiz misses, carried with its waiting answer. */
const LessonSchema = z.object({
    type: z.enum(REVIEWABLE_TYPES),
    id: z.number(),
    title: z.string(),
    slug: z.string(),
    misses: z.number(),
});
export type Lesson = z.infer<typeof LessonSchema>;

/** Bunpro's state of a review, as `ReviewState` (bunpro/items.ts). */
const ReviewStateSchema = z.object({
    id: z.number(),
    item: z.object({ type: z.enum(REVIEWABLE_TYPES), id: z.number() }),
    streak: z.number(),
    nextReview: z.nullable(z.string()),
    timesStudied: z.number(),
    accuracy: z.number(),
    recurringMastered: z.boolean(),
    updatedAt: z.nullable(z.number()),
});

/** Anki's grades: Again = 1, Good = 3. */
const GradeSchema = z.union([z.literal(1), z.literal(3)]);

/** What waits in storage for an answer; `v` is the entry's format version. */
const StoredAnswerSchema = z.object({
    v: z.literal(2),
    reviewId: z.number(),
    grade: GradeSchema,
    /** When it was captured here, or found by syncing (ms): sorts the queue. */
    at: z.number(),
    /** Bunpro's state of the review when known: the counts written are exact. */
    review: z.optional(ReviewStateSchema),
    /**
     * For the first answer of a lesson: the item and its quiz misses, as the
     * capturing tab saw them, so any tab sending it can bridge the lesson.
     */
    lesson: z.optional(LessonSchema),
    /**
     * For an answer found by syncing from Bunpro's history: the hour Bunpro
     * files it under (ms). Never used as `at`, which sorts the queue and
     * says what was sent already.
     */
    answeredHour: z.optional(z.number()),
    /**
     * For the last answer of a group found by syncing: how many Bunpro
     * answers it stands for, and how many of those came from its history.
     */
    found: z.optional(
        z.object({ answered: z.number(), fromHistory: z.number() }),
    ),
});
/** An answer not yet taken by Anki (see forwardAnswer). */
export type StoredAnswer = Omit<z.infer<typeof StoredAnswerSchema>, "v">;

/** The format before 2: a list of grades. Every answer heard here had exactly one. */
const AnswerV1Schema = z.object({
    v: z.literal(1),
    reviewId: z.number(),
    grades: z.array(GradeSchema),
    at: z.number(),
    lesson: z.optional(LessonSchema),
});

/** The answer an entry holds, whichever format version; null if it isn't a readable one. */
function readAnswer(raw: unknown): StoredAnswer | null {
    const current = StoredAnswerSchema.safeParse(raw);
    if (current.success) {
        const { v: _, ...answer } = current.data;
        return answer;
    }
    const old = AnswerV1Schema.safeParse(raw);
    if (!old.success) return null;
    const { v: _, grades, ...rest } = old.data;
    const [grade, ...more] = grades;
    return grade === undefined || more.length > 0 ? null : { ...rest, grade };
}

/**
 * One key per answer, so a tab saving one never rewrites the others (a shared
 * list loses answers when two tabs write at once).
 */
const ANSWER_PREFIX = "answer:";
export const answerKey = ({
    reviewId,
    at,
}: Pick<StoredAnswer, "reviewId" | "at">) =>
    `${ANSWER_PREFIX}${reviewId}:${at}`;
const answerKeys = () =>
    GM_listValues().filter((key) => key.startsWith(ANSWER_PREFIX));

/** Stores the answer under its own key, reading nothing. */
export function saveAnswer(answer: StoredAnswer): void {
    GM_setValue(answerKey(answer), { v: 2, ...answer });
}

/** Only the entry's format version, to tell a newer script's entry from a broken one. */
const EntryVersionSchema = z.object({ v: z.number() });

/**
 * Every waiting answer, oldest first. An entry that can't be read is deleted
 * (a version 1 entry is read if it has exactly one grade, as all answers heard
 * here do);
 * one from a newer script version (`v` above 2) is skipped and left for it.
 */
export function loadAnswers(): StoredAnswer[] {
    const found: [key: string, answer: StoredAnswer][] = [];
    for (const key of answerKeys()) {
        const raw = GM_getValue<unknown>(key, null);
        const answer = readAnswer(raw);
        if (!answer) {
            const entry = EntryVersionSchema.safeParse(raw);
            if (!entry.success || entry.data.v <= 2) GM_deleteValue(key);
            continue;
        }
        found.push([key, answer]);
    }
    found.sort(([a, x], [b, y]) => x.at - y.at || (a < b ? -1 : 1));
    return found.map(([, answer]) => answer);
}

export function deleteAnswer(answer: StoredAnswer): void {
    GM_deleteValue(answerKey(answer));
}

/** Drops waiting answers for reviews whose stubs were deleted. */
export function dropAnswers(reviewIds: ReadonlySet<number>): void {
    for (const answer of loadAnswers())
        if (reviewIds.has(answer.reviewId)) deleteAnswer(answer);
}

/** Forgets every waiting answer, and any list an older script version left. */
export function clearAnswers(): void {
    for (const key of answerKeys()) GM_deleteValue(key);
    GM_deleteValue(LEGACY_ANSWERS_KEY);
}

/**
 * What a send to a stub card is about to do, written before the answer
 * goes to Anki and deleted once the send is settled (see sending.ts). If it's
 * still there later, the send was cut short and Anki's review log says how far
 * it got. Markers are per browser: another browser's sync can still send an
 * answer whose counts never got written here.
 */
const SendingCountsSchema = z.object({
    studied: z.number(),
    misses: z.number(),
    forwardedAt: z.optional(z.number()),
});

const SendingSchema = z.object({
    v: z.literal(2),
    /** When the send began (ms): Anki's review-log IDs are the times it took the answer. */
    at: z.number(),
    /** The grade the send gives. */
    grade: GradeSchema,
    /** The counts to write once the grade is taken; null if the send writes none. */
    counts: z.nullable(SendingCountsSchema),
    /** The waiting answer this send came from (its storage key), if any. */
    answerKey: z.optional(z.string()),
});
export type Sending = Omit<z.infer<typeof SendingSchema>, "v">;

/** The format before 2: a list of grades. */
const SendingV1Schema = z.object({
    v: z.literal(1),
    at: z.number(),
    grades: z.array(GradeSchema),
    counts: z.nullable(SendingCountsSchema),
    answerKey: z.optional(z.string()),
});

/**
 * The marker an entry holds, whichever format version. A version 1 one is read
 * if it has one grade; with several (a lesson's, or a found miss's) it's
 * dropped like an unreadable one: how far such a send got can't be told from
 * the review log with one grade at a time, and it needs a tab to have closed
 * mid-send exactly as the script updated.
 */
function readSending(raw: unknown): Sending | null {
    const current = SendingSchema.safeParse(raw);
    if (current.success) {
        const { v: _, ...sending } = current.data;
        return sending;
    }
    const old = SendingV1Schema.safeParse(raw);
    if (!old.success) return null;
    const { v: _, grades, ...rest } = old.data;
    const [grade, ...more] = grades;
    return grade === undefined || more.length > 0 ? null : { ...rest, grade };
}

const SENDING_PREFIX = "sending:";
const sendingKey = (cardId: number) => `${SENDING_PREFIX}${cardId}`;

export function saveSending(cardId: number, sending: Sending): void {
    GM_setValue(sendingKey(cardId), { v: 2, ...sending });
}

/**
 * The card's marker. One that can't be read is deleted; one from a newer
 * script version (`v` above 2) is left for it, and reads as none.
 */
export function loadSending(cardId: number): Sending | null {
    const key = sendingKey(cardId);
    const raw = GM_getValue<unknown>(key, null);
    if (raw === null) return null;
    const sending = readSending(raw);
    if (sending) return sending;
    const entry = EntryVersionSchema.safeParse(raw);
    if (!entry.success || entry.data.v <= 2) GM_deleteValue(key);
    return null;
}

export function deleteSending(cardId: number): void {
    GM_deleteValue(sendingKey(cardId));
}

/** Forgets every marker (with the link: the cards are no longer ours to send to). */
function clearSendings(): void {
    for (const key of GM_listValues())
        if (key.startsWith(SENDING_PREFIX)) GM_deleteValue(key);
}

/** Older versions kept the waiting answers as one shared list under this key. */
const LEGACY_ANSWERS_KEY = "pendingAnswers";
const LegacyAnswerSchema = z.object({
    reviewId: z.number(),
    correct: z.boolean(),
    at: z.number(),
    lesson: z.optional(LessonSchema),
});

/**
 * Moves the answers of the old list to their own keys, then deletes the list.
 * Safe to repeat and to run in two tabs at once (an answer always gets the
 * same key); runs again at every flush, as a tab still running an older
 * script version may write the list until it reloads.
 */
export function adoptLegacyAnswers(): void {
    const list = GM_getValue<unknown>(LEGACY_ANSWERS_KEY, null);
    if (list === null) return;
    for (const entry of Array.isArray(list) ? list : []) {
        const parsed = LegacyAnswerSchema.safeParse(entry);
        if (!parsed.success) continue;
        const { correct, ...rest } = parsed.data;
        saveAnswer({ ...rest, grade: correct ? 3 : 1 });
    }
    GM_deleteValue(LEGACY_ANSWERS_KEY);
}

/** Item types whose new lessons are bridged automatically (off unless switched on). */
const AutoBridgeSchema = z.object({
    GrammarPoint: z.boolean(),
    Vocab: z.boolean(),
});
export type AutoBridge = z.infer<typeof AutoBridgeSchema>;

const AUTO_BRIDGE_KEY = "autoBridge";

export const loadAutoBridge = (): AutoBridge =>
    load(AUTO_BRIDGE_KEY, AutoBridgeSchema, {
        GrammarPoint: false,
        Vocab: false,
    });

export function saveAutoBridge(value: AutoBridge): void {
    GM_setValue(AUTO_BRIDGE_KEY, value);
}

/**
 * A value syncing keeps for every tab: `load` gives `fallback` until one is
 * saved (or if what's stored doesn't fit `schema`).
 */
function stored<T>(key: string, schema: z.ZodMiniType<T>, fallback: T) {
    return {
        load: (): T => load(key, schema, fallback),
        save: (value: T): void => GM_setValue(key, value),
    };
}

/** When a sync last got an answer from Anki (ms since epoch; 0: never). */
export const lastSyncRunAt = stored("syncLastRun", z.number(), 0);
/** When a full check last got through; rule 2 waits an hour after it. */
export const lastFullSyncAt = stored("syncLastFull", z.number(), 0);
/** Problems automatic syncs already reported ("reviewId:kind"), so each shows once. */
export const reportedProblems = stored<string[]>(
    "syncWarned",
    z.array(z.string()),
    [],
);
