/**
 * The events the bridge reacts to, each one a reason to change a stub or its
 * Bunpro review:
 *
 * 1. Answer: one grading of a review, an `Answer`, stored until Anki takes
 *    it (forward.ts sends them one at a time, in order). Heard in this
 *    browser through the fetch hook, with the exact time; or found by
 *    polling (`FoundAnswers`, answers given on another device or browser):
 *    Bunpro's totals say how many there were; its history of the last 24
 *    hours says which were misses, and the handler queues them as answers.
 *    Older ones are only known by the totals: the order and how many
 *    collapsed are unknown. A lesson answer is
 *    queued with the grades the lesson stands for (autoBridge.ts); the first
 *    one finds no stub and bridges the item (lessons done elsewhere aren't
 *    detected yet).
 * 2. Projected due status mismatch: Anki and Bunpro disagree on whether the
 *    item is due, now or (in a full check) within 70 min. No status is
 *    remembered between checks, so a change shows only as the mismatch it
 *    leaves. Found by polling, in two directions with different data and
 *    actions:
 *    - `ankiDue`: due in Anki, not on Bunpro;
 *    - `bunproDue`: due on Bunpro, or released within 70 min, before Anki
 *      wants it (including a stub that stopped being due in Anki).
 * 3. Bunpro gave the item a new review id: found by polling,
 *    `reviewReplaced`; the stub follows the new one. A safeguard for a case
 *    not seen in practice (reset and remove/re-add keep the id, checked
 *    2026-12-15).
 * 4. Reset on Bunpro: `bunproReset`, the item's counts dropped and its
 *    `started_studying_at` is the moment of the reset (or of mastering it).
 *    The stub keeps its schedule; the answers given since reach Anki as found
 *    answers.
 * 5. New in Anki: the stub's card was reset there (Forget), so the item isn't
 *    learned. Found by polling, `ankiNew`; the review is reset on Bunpro too.
 *
 * Syncing detects them (detect.ts, pure) and carries them out (handle.ts).
 */
import type { BridgeCounts } from "@/anki/stubs";
import type { ReviewState } from "@/bunpro/items";
import type { StoredAnswer } from "@/storage";

/** Bunpro gave the item a new review; the stub should follow it. */
export interface ReviewReplaced {
    kind: "reviewReplaced";
    reviewId: number;
}

/** Event 1: one answer Bunpro recorded for a review, as it waits in storage. */
export interface Answer extends StoredAnswer {
    kind: "answer";
}

/**
 * What detect.ts finds: answers given elsewhere, with Bunpro's state and how
 * many answers they stand for. handle.ts turns them into queued `Answer`s,
 * given Bunpro's history of the last 24 hours (bunpro/history.ts).
 */
export interface FoundAnswers {
    kind: "found";
    reviewId: number;
    /** How far Bunpro's miss count rose (each miss is Again, then Good for its wrap-up). */
    misses: number;
    answered: number;
    review: ReviewState;
}

/**
 * Event 4: Bunpro's counts are below the stub's, so the item was reset (or
 * mastered) there, and `review.startedAt` says when. Every answer Bunpro
 * counted since is an answer, except those Anki heard live.
 */
export interface BunproReset {
    kind: "bunproReset";
    review: ReviewState;
    /** `review.startedAt`, ms. */
    startedAt: number;
}

/** A projected due status mismatch: due in Anki, not on Bunpro. Bunpro should lower the item a stage. */
export interface AnkiDue {
    kind: "ankiDue";
    review: ReviewState;
}

/** A projected due status mismatch: due on Bunpro (or soon) before Anki wants it. Re-park it near Anki's interval, not before `wanted`. */
export interface BunproDue {
    kind: "bunproDue";
    review: ReviewState;
    /** When Anki wants the item, ms. */
    wanted: number;
    /** Anki's interval in days if the stub is a review card; null for a (re)learning step. */
    interval: number | null;
}

/** Event 5: the stub is new in Anki, but its review isn't at stage 0 with no answers. Reset it on Bunpro. */
export interface AnkiNew {
    kind: "ankiNew";
    review: ReviewState;
}

/**
 * Misses given elsewhere that are still in wrap-up (`review.pendingMisses`),
 * settled: Anki gets an Again for each it hasn't heard (wrapupMisses.ts).
 * Part of event 1, found at a sync instead of when a review page opens.
 */
interface UnheardMisses {
    kind: "unheardMisses";
    review: ReviewState;
}

type BridgeEvent =
    | ReviewReplaced
    | FoundAnswers
    | UnheardMisses
    | BunproReset
    | AnkiDue
    | BunproDue
    | AnkiNew;

/** Something to tell the user about; `key` names it so it's reported once. */
export interface Problem {
    kind: "problem";
    key: string;
    text: string;
}

/** Bookkeeping: Bunpro's counts are recorded in the stub. */
export interface RecordCounts {
    kind: "counts";
    counts: BridgeCounts;
}

/** Nothing to do: the stub and its review are in step. */
interface InStep {
    kind: "inStep";
}

export type Step = BridgeEvent | Problem | RecordCounts | InStep;
