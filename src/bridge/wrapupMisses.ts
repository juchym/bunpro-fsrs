/**
 * Misses given elsewhere that are still in wrap-up. Bunpro counts every wrong
 * answer an item waits for its wrap-up with (`review_misses`); the review page
 * lists those items when it opens (answers.ts watchPendingReviews). Each miss
 * Anki doesn't have yet is queued as an Again, so FSRS hears every one: a
 * wrap-up passed here would otherwise reach Anki as Good only, and later syncing
 * can't tell, as the counts the browser writes already match Bunpro's.
 *
 * The count is as of the moment the page's list was seen (`seen`). The task
 * may wait for the lock for a long time, and meanwhile the user may answer
 * here: that answer is stored at once, and must not count, nor be sent before
 * the misses. So nothing is flushed first: the misses heard are the Agains
 * at the end of Anki's log and of the answers waiting from before `seen`; the
 * ones queued are dated just before `seen`, so they sort before any later answer.
 *
 * Switched off in Experiments (storage.ts), the callers don't queue them;
 * syncing tells them once (ignoreUnheard).
 *
 * Known gap: if Anki can't be reached when the page loads, these misses aren't
 * queued, and a later sync finds one Again for the attempt from the history.
 */
import {
    findStubByReviewId,
    reviewEases,
    trailingAgains,
    type Stub,
} from "@/anki/stubs";
import type { ReviewState } from "@/bunpro/items";
import { ignoredWrapups, loadAnswers, loadLink, saveAnswer } from "@/storage";

import type { Notice } from "./entries";
import { flushPending } from "./forward";
import { ignoredOf } from "./handle";

/**
 * Queues the Agains Anki lacks for these reviews, and sends the waiting
 * answers. `seen` is when the page's list arrived (ms). Call it under the
 * lock (forward.ts enqueue).
 */
export async function queueWrapupMisses(
    reviews: ReviewState[],
    seen: number,
): Promise<void> {
    const link = loadLink();
    if (!link) return;
    for (const review of reviews) {
        // Of an item Bunpro's own FSRS schedules, only answers given here reach Anki.
        if (review.pendingMisses <= 0 || review.fsrs) continue;
        const stub = await findStubByReviewId(link, review.id);
        if (stub && !stub.newer) await queueUnheard(stub, review, seen);
    }
    await flushPending();
}

/** How many of the review's misses in wrap-up Anki hasn't heard (nor waits to). */
async function unheardCount(
    stub: Stub,
    review: ReviewState,
    seen: number,
): Promise<number> {
    const misses = review.pendingMisses;
    // Waiting answers are sent after Anki's log rows, in the order of `at`.
    const waiting = (await loadAnswers())
        .filter((a) => a.reviewId === review.id && a.at < seen)
        .map((a) => a.grade);
    // A reset on Bunpro clears its misses, but Anki's earlier Agains stay.
    const logged = await reviewEases(stub.cardId, review.startedAt ?? 0);
    const heard = trailingAgains([...logged, ...waiting]);
    return Math.max(0, misses - heard);
}

/**
 * Stores one Again for each of the review's misses that Anki hasn't heard.
 * Syncing uses it too, for the items it finds in wrap-up, and the Log's
 * Recover button (`recovered`). Returns how many.
 */
export async function queueUnheard(
    stub: Stub,
    review: ReviewState,
    seen: number,
    recovered = false,
): Promise<number> {
    const unheard = await unheardCount(stub, review, seen);
    if (unheard <= 0) return 0;
    // `updatedAt` changes with anything that touches the review, so it can't
    // date the misses: they are placed a ms apart, the last just before `seen`,
    // skipping a time that a waiting answer of the review already has (its
    // key is made of the time, and saving would replace it).
    const taken = new Set(
        (await loadAnswers())
            .filter((a) => a.reviewId === review.id)
            .map((a) => a.at),
    );
    const times: number[] = [];
    for (let at = seen - 1; times.length < unheard; at--)
        if (!taken.has(at)) times.unshift(at);
    await Promise.all(
        times.map((at) =>
            saveAnswer({
                reviewId: review.id,
                grade: 1,
                at,
                review,
                source: { kind: "wrapup" },
                ...(recovered ? { recovered } : {}),
            }),
        ),
    );
    return unheard;
}

/** The misses of each review already told as ignored, by review id. */
const toldIgnored = (): Map<number, number> =>
    new Map(ignoredWrapups.load().map((e) => [e.reviewId, e.misses]));

const saveIgnored = (told: Map<number, number>): void =>
    ignoredWrapups.save(
        [...told].map(([reviewId, misses]) => ({ reviewId, misses })),
    );

/**
 * With the switch off the unheard misses stay unheard, so each sync would find
 * them again: the notice for the ones not told yet (null if none), remembering
 * how many were told. Only the misses beyond those told count as new.
 */
export async function ignoreUnheard(
    stub: Stub,
    review: ReviewState,
    seen: number,
): Promise<Notice | null> {
    const unheard = await unheardCount(stub, review, seen);
    const told = toldIgnored();
    const fresh = unheard - (told.get(review.id) ?? 0);
    if (fresh <= 0) return null;
    told.set(review.id, unheard);
    saveIgnored(told);
    return {
        kind: "notSent",
        source: "wrapups",
        grades: Array<1>(fresh).fill(1),
        recover: { ...ignoredOf(stub.name, review), kind: "wrapup" },
    };
}

/** Forgets what was told for a review that left its wrap-up, so a later one is told again. */
export function forgetIgnored(reviewId: number): void {
    const told = toldIgnored();
    if (told.delete(reviewId)) saveIgnored(told);
}
