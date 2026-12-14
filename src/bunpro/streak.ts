/**
 * Setting an item's SRS stage (Bunpro's own "set streak" action).
 *
 * Tested 2026-12-04/11: raising sets next_review = now + the stage's interval
 * times the SRS interval modifier (floored to 3 AM with daily Review Queueing
 * Timing; hourly timing untested); lowering makes the item
 * due at once.
 */
import { bunproRequest } from "./api";

export async function setStreak(
    reviewId: number,
    stage: number,
): Promise<void> {
    await bunproRequest("PATCH", "/reviews/update_via_action_type", {
        action_type: "set_streak",
        new_streak: stage,
        review_ids: [reviewId],
    });
}
