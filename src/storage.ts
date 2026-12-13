/** Script settings in Tampermonkey's storage. Anki stays the source of truth. */
import * as z from "@/schema";
import { GM_getValue, GM_setValue } from "$";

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
    savePending([]);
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

/** Answers captured but not yet taken by Anki (stored at once, see forwardAnswer). */
const PendingAnswerSchema = z.object({
    reviewId: z.number(),
    correct: z.boolean(),
    at: z.number(),
    /**
     * For a lesson answer: the item and its quiz misses, as the capturing tab
     * saw them, so any tab sending it can bridge the lesson.
     */
    lesson: z.optional(LessonSchema),
});
export type PendingAnswer = z.infer<typeof PendingAnswerSchema>;

const PENDING_KEY = "pendingAnswers";

export const loadPending = (): PendingAnswer[] =>
    load(PENDING_KEY, z.array(PendingAnswerSchema), []);

export function savePending(pending: PendingAnswer[]): void {
    GM_setValue(PENDING_KEY, pending);
}

/** Drops waiting answers for reviews whose stubs were deleted. */
export function dropPending(reviewIds: ReadonlySet<number>): void {
    const pending = loadPending();
    const kept = pending.filter((p) => !reviewIds.has(p.reviewId));
    if (kept.length !== pending.length) savePending(kept);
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
