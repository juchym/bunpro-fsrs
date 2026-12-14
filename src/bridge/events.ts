/**
 * The events the bridge reacts to, each one a reason to change a stub or its
 * Bunpro review:
 *
 * 1. Bunpro review: an answer to a review. Heard in this browser through the
 *    fetch hook (forward.ts); answers given elsewhere (another device or
 *    browser) are found by polling, as the `review` event below.
 * 2. Bunpro lesson: a lesson answer. Heard in this browser (autoBridge.ts);
 *    lessons done elsewhere aren't detected.
 * 3. Projected due status mismatch: Anki and Bunpro disagree on whether the
 *    item is due, now or (in a full check) within 70 min. No status is
 *    remembered between checks, so a change shows only as the mismatch it
 *    leaves. Found by polling, in two directions with different data and
 *    actions:
 *    - `ankiDue`: due in Anki, not on Bunpro;
 *    - `bunproDue`: due on Bunpro, or released within 70 min, before Anki
 *      wants it (including a stub that stopped being due in Anki).
 * 4. Bunpro replaced the review (a reset, or removed and added again): found
 *    by polling, `reviewReplaced`; the stub follows the new one.
 *
 * Syncing detects them (detect.ts, pure) and carries them out (handle.ts).
 */
import type { BunproCounts } from "@/anki/stubs";
import type { ReviewState } from "@/bunpro/items";

/** Bunpro gave the item a new review; the stub should follow it. */
export interface ReviewReplaced {
    kind: "reviewReplaced";
    reviewId: number;
}

/** Answers given elsewhere: Bunpro's counts are higher than the stub's. */
export interface ReviewElsewhere {
    kind: "review";
    review: ReviewState;
    answered: number;
    missed: number;
}

/** A projected due status mismatch: due in Anki, not on Bunpro. Bunpro should lower the item a stage. */
export interface AnkiDue {
    kind: "ankiDue";
    review: ReviewState;
}

/** A projected due status mismatch: due on Bunpro (or soon) before Anki wants it. Re-park it to `wanted`. */
export interface BunproDue {
    kind: "bunproDue";
    review: ReviewState;
    /** When Anki wants the item, ms. */
    wanted: number;
}

type BridgeEvent = ReviewReplaced | ReviewElsewhere | AnkiDue | BunproDue;

/** Something to tell the user about; `key` names it so it's reported once. */
export interface Problem {
    kind: "problem";
    key: string;
    text: string;
}

/** Bookkeeping: Bunpro's counts are recorded in the stub. */
export interface RecordCounts {
    kind: "counts";
    counts: BunproCounts;
}

/** Nothing to do: the stub and its review are in step. */
interface InStep {
    kind: "inStep";
}

export type Step = BridgeEvent | Problem | RecordCounts | InStep;
