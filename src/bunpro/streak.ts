/**
 * Setting an item's SRS stage (Bunpro's own "set streak" action).
 *
 * Tested 2026-12-04/11: raising sets next_review = now + the stage's interval
 * times the SRS interval modifier (floored to 3 AM with daily Review Queueing
 * Timing; hourly timing untested); lowering makes the item
 * due at once.
 *
 * Tested 2026-12-22: raising an item flagged `is_recurring_mastered` (Master+)
 * to stage 12 sets next_review about 242½ days from now, floored like the
 * other stages, and keeps the flag.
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
 * Bunpro's own "remove from reviews" action. Tested 2026-12-21 (review
 * 63066856): 200 with the SAME review id, streak 0, next_review null,
 * complete false; the item shows up in Lessons again. The response isn't read.
 */
export async function removeReview(
    reviewId: number,
    item: ItemRef,
): Promise<void> {
    await bunproRequest("PATCH", "/reviews/update_via_action_type", {
        action_type: "remove",
        deck_id: null,
        review_ids: [reviewId],
        reviewables: [[item.type, item.id]],
    });
    queueChanged();
}

/**
 * Bunpro's "add to reviews" action for an item removed from them. Tested
 * 2026-12-21 (review 63066856): 200 with the SAME review id, streak 0,
 * next_review = now, complete true. It takes no review id. The response isn't read.
 */
export async function addReview(item: ItemRef): Promise<void> {
    await bunproRequest("PATCH", "/reviews/update_via_action_type", {
        action_type: "add",
        deck_id: null,
        reviewables: [[item.type, item.id]],
    });
    queueChanged();
}
