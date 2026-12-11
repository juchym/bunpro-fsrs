/** The user's review records (one per item they've added to reviews). */
import { z } from "zod/mini";

import { bunproRequest, BunproError } from "./api";

export const REVIEWABLE_TYPES = ["Vocab", "GrammarPoint"] as const;
export type ReviewableType = (typeof REVIEWABLE_TYPES)[number];

export const isReviewableType = (value: string): value is ReviewableType =>
    (REVIEWABLE_TYPES as readonly string[]).includes(value);

export interface Review {
    id: number;
    reviewableType: ReviewableType;
    reviewableId: number;
}

const ReviewIndex = z.object({
    data: z.array(
        z.object({
            id: z.string(),
            attributes: z.object({
                reviewable_type: z.string(),
                reviewable_id: z.number(),
            }),
        }),
    ),
});

/** All of the user's reviews of one type, in one request. */
export async function fetchReviews(type: ReviewableType): Promise<Review[]> {
    const raw = await bunproRequest<unknown>(
        "GET",
        `/reviews/hydrate_reviewable_index?reviewable_type=${type}`,
    );
    const parsed = ReviewIndex.safeParse(raw);
    if (!parsed.success) {
        throw new BunproError(
            `Bunpro's ${type} review list has an unexpected format.`,
        );
    }
    return parsed.data.data
        .filter((r) => r.attributes.reviewable_type === type)
        .map((r) => ({
            id: Number(r.id),
            reviewableType: type,
            reviewableId: r.attributes.reviewable_id,
        }));
}
