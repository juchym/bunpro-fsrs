/**
 * The events the bridge reacts to, each one a reason to change a stub or its
 * Bunpro review:
 *
 * 1. Answer: one grading of a review, an `Answer`, stored until Anki takes
 *    it (forward.ts sends them one at a time, in order). Heard in this
 *    browser through the fetch hook, with the exact time; or found by
 *    polling (`FoundAnswers`, answers given on another device or browser):
 *    Bunpro's totals say how many there were; its history (the last 24 hours
 *    and the last session) says which were misses, and the handler queues
 *    them as answers.
 *    Older ones are only known by the totals: the order and how many
 *    collapsed are unknown. A lesson answer is
 *    queued with the grades the lesson stands for (autoBridge.ts); if the first
 *    one finds no stub, it bridges the item (lessons done elsewhere aren't
 *    detected yet).
 * 2. Due status mismatch: Anki and Bunpro disagree on whether the
 *    item is due, now. No status is
 *    remembered between checks, so a change shows only as the mismatch it
 *    leaves. Found by polling, in two directions with different data and
 *    actions:
 *    - `ankiDue`: due in Anki, not on Bunpro (or, in a full check, due on
 *      both but not at the stage Anki's interval gives);
 *    - `park`: not in Anki, and not being (re)learned there (including a
 *      stub that stopped being due in Anki, and a suspended or buried one),
 *      but due on Bunpro or not at the stage Anki's interval gives (or, in a
 *      full check, at it but dated before Anki's due date).
 * 3. Bunpro gave the item a new review id: found by polling,
 *    `reviewReplaced`; the stub follows the new one. A safeguard for a case
 *    not seen in practice (reset and remove/re-add keep the id, checked
 *    2026-12-15).
 * 4. Reset on Bunpro: `bunproReset`, the item's counts dropped and its
 *    `started_studying_at` is the moment of the reset (or of mastering it).
 *    The stub keeps its schedule; the answers given since reach Anki as found
 *    answers.
 * 5. New in Anki: the stub's card was reset there (Forget), so the item isn't
 *    learned. Found by polling, `ankiNew`; the item is removed from reviews on
 *    Bunpro (it comes back as a lesson). Once removed it stays so: nothing to do.
 * 6. Removed from reviews on Bunpro while the card isn't new in Anki: found by
 *    polling, `addBack`; the item is added to reviews again (and moved to the
 *    stage Anki's interval gives). To stop studying an item, unbridge it.
 *
 * Syncing detects them (detect.ts, pure) and carries them out (handle.ts).
 */
import type { BridgeCounts } from "@/anki/stubs";
import type { ReviewState } from "@/bunpro/items";
import type { Change, StoredAnswer } from "@/storage";
import { messageOf } from "@/util";

/** A move to `stage` on Bunpro failed; `change` is what was done before it did. */
export class MoveError extends Error {
    constructor(
        readonly stage: number,
        cause: unknown,
        readonly change: (Change & { before: ReviewState }) | null,
    ) {
        super(messageOf(cause), { cause });
    }
}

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
 * given Bunpro's history of the last 24 hours and the last session
 * (bunpro/history.ts).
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
 * Event 4: Bunpro's counts are below the stub's and it started the review over
 * after the stub was made, so the item was reset (or mastered) there, and
 * `review.startedAt` says when. Every answer Bunpro
 * counted since is an answer, except those Anki heard live.
 */
export interface BunproReset {
    kind: "bunproReset";
    review: ReviewState;
    /** `review.startedAt`, ms. */
    startedAt: number;
}

/**
 * Due in Anki, but not on Bunpro, or (full checks) due there too at another
 * stage than Anki's interval gives. Lowering makes it due: to `stage`, raising
 * it above that first if need be, or by one stage (at stage 0, raise it to 1
 * first).
 */
export interface AnkiDue {
    kind: "ankiDue";
    review: ReviewState;
    /** The stage to end at; null: one below the present one. */
    stage: number | null;
}

/** Not due in Anki, and not being (re)learned there, but due on Bunpro, at another stage than Anki's interval gives, or dated before Anki's due date. Park it at `stage`. */
export interface Park {
    kind: "park";
    review: ReviewState;
    /** The stage to park at (see stageForInterval: Later or Earlier). */
    stage: number;
    /**
     * Set the stage again though the item is at it: its date is before this,
     * when Anki's due day starts (ms).
     */
    dueAt?: number;
}

/** Event 5: the stub is new in Anki, but its item is in reviews on Bunpro. Remove it from them. */
export interface AnkiNew {
    kind: "ankiNew";
    review: ReviewState;
}

/** Event 6: the item was removed from reviews on Bunpro, but Anki has it learned. */
export interface AddBack {
    kind: "addBack";
    /** The removed item's record. */
    review: ReviewState;
    /** Where to move it once added (it comes back at stage 0, due now): `due` keeps it due, else it is parked. Null if Anki is (re)learning it. */
    move: { stage: number; due: boolean } | null;
}

/**
 * Misses given elsewhere that are still in wrap-up (`review.pendingMisses`):
 * Anki gets an Again for each it hasn't heard (wrapupMisses.ts).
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
    | Park
    | AnkiNew
    | AddBack;

/** Why an item isn't synced; `key` names it so it's reported once. */
export interface Problem {
    kind: "problem";
    key: string;
    reason: string;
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
