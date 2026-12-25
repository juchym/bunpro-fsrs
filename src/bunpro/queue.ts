/**
 * Bunpro's review queue (`GET /user_stats/review_queue`): the next 500 items
 * to come due, soonest first, with no review IDs. Bunpro gives it an ETag and
 * answers 304 while nothing in it changed, so asking often is cheap. It doesn't
 * change as items come due with time, so the times in a kept copy tell what is
 * due now. Never
 * `GET /reviews/quiz_index`: each of those opens a review session.
 */
import * as z from "@/schema";
import { queueCache } from "@/storage";

import { BunproChangedError, bunproRequestIfChanged } from "./api";

const Queue = z.array(
    z.object({
        reviewable: z.object({
            data: z.object({
                attributes: z.object({
                    id: z.number(),
                    type_pascal: z.string(),
                }),
            }),
        }),
        next_review: z.string(),
    }),
);

export interface QueueEntry {
    /** "Vocab", "GrammarPoint": not checked here. */
    type: string;
    id: number;
    /** ms since epoch. */
    nextReview: number;
}

/**
 * The queue, from Bunpro if it changed since the copy kept with its ETag (see
 * `queueCache`), else that copy (`unchanged`). A new one is kept at once. An
 * empty copy has no ETag, so Bunpro always answers 200 to it.
 */
export async function readReviewQueue(): Promise<{
    entries: QueueEntry[];
    unchanged: boolean;
}> {
    const cached = queueCache.load();
    const reply = await bunproRequestIfChanged(
        "/user_stats/review_queue",
        cached.etag,
    );
    if (!reply) return { entries: cached.entries, unchanged: true };
    const parsed = Queue.safeParse(reply.body);
    if (!parsed.success)
        throw new BunproChangedError(
            "its reply doesn't have the format we know",
        );
    const entries = parsed.data.map((entry) => ({
        type: entry.reviewable.data.attributes.type_pascal,
        id: entry.reviewable.data.attributes.id,
        nextReview: Date.parse(entry.next_review),
    }));
    queueCache.save({ etag: reply.etag, entries });
    return { entries, unchanged: false };
}
