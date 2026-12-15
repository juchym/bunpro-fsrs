/**
 * The events the bridge reacts to, each one a reason to change a stub or its
 * Bunpro review:
 *
 * 1. Answer: an answer Bunpro recorded for a review, an `Answer`. Heard in
 *    this browser through the fetch hook (forward.ts), and stored until Anki
 *    takes it; answers given elsewhere (another device or browser) are found
 *    by polling, and not stored: syncing finds them again each time. A lesson
 *    answer is an answer for an item with no stub yet, heard here with its
 *    lesson context (autoBridge.ts bridges it); lessons done elsewhere aren't
 *    detected yet.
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
 * 4. New in Anki: the stub's card was reset there (Forget), so the item isn't
 *    learned. Found by polling, `ankiNew`; the review is reset on Bunpro too.
 *
 * Syncing detects them (detect.ts, pure) and carries them out (handle.ts).
 */
import type { BridgeCounts } from "@/anki/stubs";
import type { ReviewState } from "@/bunpro/items";
import type { Lesson } from "@/storage";

/** Bunpro gave the item a new review; the stub should follow it. */
export interface ReviewReplaced {
    kind: "reviewReplaced";
    reviewId: number;
}

/** Event 1: answers Bunpro recorded for a review. */
export interface Answer {
    kind: "answer";
    reviewId: number;
    /** Anki grades in order: Again = 1, Good = 3. One when heard here; [1, 3] or [3] when found by syncing. */
    grades: (1 | 3)[];
    /** When it was captured in this browser (ms); only for answers heard here. */
    at?: number;
    /** How many Bunpro answers these grades stand for, when found by syncing (several collapse into one). */
    answered?: number;
    /** Bunpro's state of the review, when read: its counts are exact. */
    review?: ReviewState;
    /** For a lesson answer heard here: the item and its quiz misses. */
    lesson?: Lesson;
}

/** What detect.ts finds: answers given elsewhere, with Bunpro's state and how many answers they stand for. */
export type FoundAnswer = Answer &
    Required<Pick<Answer, "answered" | "review">>;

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

/** Event 4: the stub is new in Anki, but its review isn't at stage 0 with no answers. Reset it on Bunpro. */
export interface AnkiNew {
    kind: "ankiNew";
    review: ReviewState;
}

type BridgeEvent = ReviewReplaced | FoundAnswer | AnkiDue | BunproDue | AnkiNew;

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
