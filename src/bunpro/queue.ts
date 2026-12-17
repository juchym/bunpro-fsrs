/**
 * Bunpro's review queue (`GET /user_stats/review_queue`): the next 500 items
 * to come due, soonest first, with no review IDs. Bunpro gives it an ETag and
 * answers 304 while nothing in it changed, so asking often is cheap. Never
 * `GET /reviews/quiz_index`: each of those opens a review session.
 */
import * as z from "@/schema";
import { queueEtag } from "@/storage";

import { bunproRequestIfChanged } from "./api";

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

export type QueueRead =
    | { changed: false }
    | {
          changed: true;
          /** Null if Bunpro's reply doesn't have the format we know. */
          entries: QueueEntry[] | null;
          /** To keep with `queueEtag` once the change has been dealt with. */
          etag: string | null;
      };

/** The queue if it changed since the last one handled (see `queueEtag`). */
export async function readReviewQueue(): Promise<QueueRead> {
    const reply = await bunproRequestIfChanged(
        "/user_stats/review_queue",
        queueEtag.load(),
    );
    if (!reply) return { changed: false };
    const parsed = Queue.safeParse(reply.body);
    return {
        changed: true,
        etag: reply.etag,
        entries: parsed.success
            ? parsed.data.map((entry) => ({
                  type: entry.reviewable.data.attributes.type_pascal,
                  id: entry.reviewable.data.attributes.id,
                  nextReview: Date.parse(entry.next_review),
              }))
            : null,
    };
}
