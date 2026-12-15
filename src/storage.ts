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

/** What waits in storage for an answer heard here; `v` is the entry's format version. */
const StoredAnswerSchema = z.object({
    v: z.literal(1),
    reviewId: z.number(),
    /** Anki grades in order: Again = 1, Good = 3. */
    grades: z
        .array(z.union([z.literal(1), z.literal(3)]))
        .check({ test: (g) => g.length > 0, expected: "at least one grade" }),
    at: z.number(),
    /**
     * For a lesson answer: the item and its quiz misses, as the capturing tab
     * saw them, so any tab sending it can bridge the lesson.
     */
    lesson: z.optional(LessonSchema),
});
/** An answer captured here and not yet taken by Anki (see forwardAnswer). */
export type StoredAnswer = Omit<z.infer<typeof StoredAnswerSchema>, "v">;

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
    const { reviewId, grades, at, lesson } = answer;
    GM_setValue(answerKey(answer), {
        v: 1,
        reviewId,
        grades,
        at,
        ...(lesson ? { lesson } : {}),
    });
}

/** Only the entry's format version, to tell a newer script's entry from a broken one. */
const EntryVersionSchema = z.object({ v: z.number() });

/**
 * Every waiting answer, oldest first. An entry that can't be read is deleted;
 * one from a newer script version (`v` above 1) is skipped and left for it.
 */
export function loadAnswers(): StoredAnswer[] {
    const found: [key: string, answer: StoredAnswer][] = [];
    for (const key of answerKeys()) {
        const parsed = StoredAnswerSchema.safeParse(GM_getValue(key, null));
        if (!parsed.success) {
            const entry = EntryVersionSchema.safeParse(GM_getValue(key, null));
            if (!entry.success || entry.data.v <= 1) GM_deleteValue(key);
            continue;
        }
        const { v: _, ...answer } = parsed.data;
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
 * What a send to a stub card is about to do, written before the first answer
 * goes to Anki and deleted once the send is settled (see sending.ts). If it's
 * still there later, the send was cut short and Anki's review log says how far
 * it got. Markers are per browser: another browser's sync can still send an
 * answer whose counts never got written here.
 */
const SendingSchema = z.object({
    v: z.literal(1),
    /** When the send began (ms): Anki's review-log IDs are the times it took answers. */
    at: z.number(),
    /** Every grade the send gives, in order. */
    grades: z.array(z.union([z.literal(1), z.literal(3)])),
    /** The counts to write once every grade is taken; null if the send writes none. */
    counts: z.nullable(
        z.object({
            studied: z.number(),
            misses: z.number(),
            forwardedAt: z.optional(z.number()),
        }),
    ),
    /** The waiting answer this send came from (its storage key), if any. */
    answerKey: z.optional(z.string()),
});
export type Sending = Omit<z.infer<typeof SendingSchema>, "v">;

const SENDING_PREFIX = "sending:";
const sendingKey = (cardId: number) => `${SENDING_PREFIX}${cardId}`;

export function saveSending(cardId: number, sending: Sending): void {
    GM_setValue(sendingKey(cardId), { v: 1, ...sending });
}

/**
 * The card's marker. One that can't be read is deleted; one from a newer
 * script version (`v` above 1) is left for it, and reads as none.
 */
export function loadSending(cardId: number): Sending | null {
    const key = sendingKey(cardId);
    const raw = GM_getValue<unknown>(key, null);
    if (raw === null) return null;
    const parsed = SendingSchema.safeParse(raw);
    if (parsed.success) {
        const { v: _, ...sending } = parsed.data;
        return sending;
    }
    const entry = EntryVersionSchema.safeParse(raw);
    if (!entry.success || entry.data.v <= 1) GM_deleteValue(key);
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
        saveAnswer({ ...rest, grades: [correct ? 3 : 1] });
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
