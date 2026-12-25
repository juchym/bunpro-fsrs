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
 *
 * Seen live 2026-12-25: the reply to set_streak holds the review as hydrate
 * does, as it is after the change.
 */
import { queueChanged } from "@/storage";

import { bunproRequest } from "./api";
import { type ItemRef, reviewInReply, type ReviewState } from "./items";

/** Returns the review after the change; null if the reply doesn't say. */
export async function setStreak(
    reviewId: number,
    stage: number,
): Promise<ReviewState | null> {
    const reply = await bunproRequest<unknown>(
        "PATCH",
        "/reviews/update_via_action_type",
        {
            action_type: "set_streak",
            new_streak: stage,
            review_ids: [reviewId],
        },
    );
    queueChanged();
    return reviewInReply(reply, reviewId);
}

/**
 * Bunpro's own "remove from reviews" action. Tested 2026-12-21 (review
 * 63066856): 200 with the SAME review id, streak 0, next_review null,
 * complete false; the item shows up in Lessons again. Seen live 2026-12-25: the
 * reply holds the review, like set_streak's. Returns it; null if it isn't there.
 */
export async function removeReview(
    reviewId: number,
    item: ItemRef,
): Promise<ReviewState | null> {
    const reply = await bunproRequest<unknown>(
        "PATCH",
        "/reviews/update_via_action_type",
        {
            action_type: "remove",
            deck_id: null,
            review_ids: [reviewId],
            reviewables: [[item.type, item.id]],
        },
    );
    queueChanged();
    return reviewInReply(reply, reviewId);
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
