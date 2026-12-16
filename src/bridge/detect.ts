/**
 * Detecting events (events.ts) for one stub: pure, no requests. Syncing
 * reads both sides, asks this what happened, and has handle.ts carry it out.
 */
import { type AnkiDay, countsOf, dayStarts, type Stub } from "@/anki/stubs";
import type { ReviewState } from "@/bunpro/items";

import type { Problem, Step } from "./events";

/** How long a review must be unchanged on Bunpro before new counts count as answers given elsewhere. */
export const SETTLE_MS = 2 * 60 * 1000;
/**
 * A full check also moves items Bunpro releases within this long, if that's
 * before Anki wants them: the next full check (an hour on, or later in a
 * throttled tab) would come too late. Only these few, not every stub.
 */
export const PREEMPT_MS = 70 * 60 * 1000;

export interface DetectInput {
    stub: Pick<
        Stub,
        "name" | "reviewId" | "counts" | "newer" | "queue" | "due" | "interval"
    >;
    /** Null if Bunpro has no review of the item. */
    review: ReviewState | null;
    dueInAnki: boolean;
    /** Whether the stub's card has any review-log row (see cardsWithReviews). */
    hasHistory: boolean;
    now: number;
    /** A full check: also looks ahead (PREEMPT_MS). */
    full: boolean;
    /** Anki's day; null in a quick check, or if it couldn't be read. */
    today: AnkiDay | null;
}

/** What to do with the stub, in order. */
export type Plan =
    { kind: "skip" } | Problem | { kind: "steps"; steps: Step[] };

/** When Anki next wants the stub; null if Anki's day is unknown. */
const wantedAt = (
    stub: Pick<Stub, "queue" | "due">,
    today: AnkiDay | null,
): number | null =>
    // Queue 1: intraday step, `due` in epoch seconds. Reviews (2) and
    // interday steps (3) are due on a day number.
    stub.queue === 1 ? stub.due * 1000 : today && dayStarts(today, stub.due);

export function detect(input: DetectInput): Plan {
    const { stub, review, dueInAnki, hasHistory, now, full, today } = input;
    // Never overwrite what a newer version of this script wrote.
    if (stub.newer)
        return {
            kind: "problem",
            key: `${stub.reviewId}:newer`,
            text: `${stub.name} (its bridge state was written by a newer version of this script: update the script)`,
        };
    if (!review)
        return {
            kind: "problem",
            key: `${stub.reviewId}:removed`,
            text: `${stub.name} (not in your Bunpro reviews any more; unbridge it from its page if you removed it)`,
        };
    const steps: Step[] = [];
    // Same item, new review id: the stub follows it. A safeguard for a case
    // not seen in practice (reset and remove/re-add keep the id, checked
    // 2026-12-15; the account was checked). The old review's counts
    // don't apply to the new one.
    const replaced = review.id !== stub.reviewId;
    if (replaced) steps.push({ kind: "reviewReplaced", reviewId: review.id });
    const known = replaced ? null : stub.counts;

    // Answers given elsewhere first.
    const counts = countsOf(review);
    const answered = known ? counts.studied - known.studied : 0;
    // Bunpro counts an answer a moment before this browser hears of it; one
    // given here reaches the stub within seconds. Only a review left
    // unchanged for a while has answers from elsewhere.
    const settling =
        review.updatedAt !== null && now - review.updatedAt < SETTLE_MS;
    // Fewer answers than the stub recorded: reset (or mastered) on Bunpro,
    // which sets `startedAt`. Without it (not expected) it's taken for
    // nothing special: the counts are adopted below.
    if (known && answered < 0 && review.startedAt !== null) {
        if (settling) return { kind: "skip" };
        steps.push({
            kind: "bunproReset",
            review,
            startedAt: review.startedAt,
        });
        // The next check looks at due status.
        return { kind: "steps", steps };
    }
    if (known && answered > 0) {
        if (settling) return { kind: "skip" };
        // Bunpro counts a miss and its wrap-up re-ask as one answer (seen
        // 2026-12-12: Again, Good took a stub from 1/0 to 2/1), so a missed
        // one is Again, Good, as in the browser, and a correct one Good.
        // How many were misses is the rise in the miss count. The handler
        // tells them apart by Bunpro's history where it reaches; the rest
        // collapse into one (missed if any was): their order is unknown, and
        // same-moment repeats would teach FSRS nothing anyway.
        steps.push({
            kind: "found",
            reviewId: review.id,
            misses: counts.misses - known.misses,
            answered,
            review,
        });
        // The next check looks at due status.
        return { kind: "steps", steps };
    }
    const countsDiffer =
        known?.studied !== counts.studied || known.misses !== counts.misses;

    // New in Anki (queue 0; Anki's `is:new` searches card type 0): the card
    // was reset, so the item isn't learned. A card given a due date by hand
    // is a review card, not new. Anki has no date for it (`due` is its place
    // in the new queue), so none of the due rules below apply.
    if (stub.queue === 0) {
        // Reset on Bunpro already (it's due there since): nothing to do.
        if (review.streak === 0 && review.timesStudied === 0) {
            if (countsDiffer) steps.push({ kind: "counts", counts });
            steps.push({ kind: "inStep" });
        } else if (!hasHistory) {
            // Added, but the tab closed before it was scheduled: nobody reset
            // it, and the item may well be learned. Never touch Bunpro for it.
            steps.push({
                kind: "problem",
                key: `${review.id}:unscheduled`,
                text: `${stub.name} (its stub was never scheduled in Anki; unbridge it and bridge it again)`,
            });
        } else steps.push({ kind: "ankiNew", review });
        return { kind: "steps", steps };
    }
    if (countsDiffer) steps.push({ kind: "counts", counts });

    // Mid-wrap-up on Bunpro (a miss given, the re-ask not passed yet; also
    // if the user left it unfinished): the user is answering it, and moving
    // it now would break Bunpro's re-ask. It's due on Bunpro anyway; once the
    // wrap-up is passed the answer reaches Anki, and the next check follows
    // Anki again. Its misses reach Anki meanwhile, once settled: a miss given
    // here is counted by Bunpro a moment before it is queued here.
    if (review.pendingMisses > 0) {
        if (!settling) steps.push({ kind: "unheardMisses", review });
        steps.push({ kind: "inStep" });
        return { kind: "steps", steps };
    }

    const wanted = wantedAt(stub, today);
    const next =
        review.nextReview === null ? null : Date.parse(review.nextReview);
    const dueOnBunpro = next !== null && next <= now;
    // Released soon, but before Anki wants it.
    const releasedEarlySoon =
        full &&
        !dueInAnki &&
        next !== null &&
        next - now < PREEMPT_MS &&
        wanted !== null &&
        next < wanted;

    if (dueInAnki && !dueOnBunpro) {
        steps.push(
            review.streak <= 0
                ? {
                      kind: "problem",
                      key: `${review.id}:stage0`,
                      text: `${stub.name} (already at stage 0)`,
                  }
                : { kind: "ankiDue", review },
        );
    } else if (!dueInAnki && (dueOnBunpro || releasedEarlySoon)) {
        steps.push(
            wanted === null
                ? {
                      kind: "problem",
                      key: `${review.id}:nodate`,
                      text: `${stub.name} (couldn't read its due date in Anki)`,
                  }
                : {
                      kind: "bunproDue",
                      review,
                      wanted,
                      interval: stub.queue === 2 ? stub.interval : null,
                  },
        );
    } else {
        steps.push({ kind: "inStep" });
    }
    return { kind: "steps", steps };
}
