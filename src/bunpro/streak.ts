/**
 * Setting an item's SRS stage (Bunpro's own "set streak" action).
 *
 * Tested 2026-12-04/11: raising sets next_review = now + the stage's interval
 * times the SRS interval modifier (floored to 3 AM with daily Review Queueing
 * Timing; hourly timing untested); lowering makes the item
 * due at once.
 */
import { queueChanged } from "@/storage";

import { bunproRequest } from "./api";
import type { ItemRef } from "./items";

export async function setStreak(
    reviewId: number,
    stage: number,
): Promise<void> {
    await bunproRequest("PATCH", "/reviews/update_via_action_type", {
        action_type: "set_streak",
        new_streak: stage,
        review_ids: [reviewId],
    });
    queueChanged();
}

/**
 * Bunpro's own "reset" action: the review goes back to stage 0, due at once.
 * Tested 2026-12-15 (review 63066856): 200 with the SAME review id, streak 0,
 * next_review = started_studying_at = now, times_studied 0, accuracy null,
 * complete true. It's an active review, not a lesson. The response isn't read.
 */
export async function resetReview(
    reviewId: number,
    item: ItemRef,
): Promise<void> {
    await bunproRequest("PATCH", "/reviews/update_via_action_type", {
        action_type: "reset",
        deck_id: null,
        review_ids: [reviewId],
        reviewables: [[item.type, item.id]],
    });
    queueChanged();
}
