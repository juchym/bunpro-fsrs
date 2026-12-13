/** One item and the user's review of it. */
import { z } from "zod/mini";

import { bunproRequest, BunproError } from "./api";
import type { ReviewableType } from "./reviews";

export interface Item {
    type: ReviewableType;
    id: number;
    title: string;
    slug: string;
}

/** Same shape for grammar points and vocab. */
const ItemResponse = z.object({
    data: z.object({
        id: z.string(),
        attributes: z.object({ title: z.string(), slug: z.string() }),
    }),
});

const ITEM_PATHS: Record<ReviewableType, { api: string; page: string }> = {
    GrammarPoint: { api: "grammar_point", page: "grammar_points" },
    Vocab: { api: "vocab", page: "vocabs" },
};

/** Item page path (`/grammar_points/{slug}`, `/vocabs/{slug}`) → type and slug. */
export function parseItemPath(
    path: string,
): { type: ReviewableType; slug: string } | null {
    for (const [type, paths] of Object.entries(ITEM_PATHS)) {
        const match = new RegExp(`^/${paths.page}/([^/?#]+)`).exec(path);
        if (match)
            return {
                type: type as ReviewableType,
                slug: decodeURIComponent(match[1]),
            };
    }
    return null;
}

export async function fetchItem(
    type: ReviewableType,
    slug: string,
): Promise<Item> {
    const raw = await bunproRequest<unknown>(
        "GET",
        `/reviewables/${ITEM_PATHS[type].api}/${encodeURIComponent(slug)}?locale=en`,
    );
    const parsed = ItemResponse.safeParse(raw);
    if (!parsed.success)
        throw new BunproError("Bunpro's item data has an unexpected format.");
    const { id, attributes } = parsed.data.data;
    return {
        type,
        id: Number(id),
        title: attributes.title,
        slug: attributes.slug,
    };
}

export interface ReviewState {
    id: number;
    streak: number;
    /** ISO time; null if Bunpro has none. */
    nextReview: string | null;
    timesStudied: number;
    /** Percent, 0–100. */
    accuracy: number;
    /** Master+: comes back every recurring interval, whatever Anki says. */
    recurringMastered: boolean;
    /** When Bunpro last changed the review (an answer or a stage change), ms; null if not given. */
    updatedAt: number | null;
}

const HydrateResponse = z.object({
    data: z.array(
        z.object({
            id: z.string(),
            attributes: z.object({
                reviewable_type: z.string(),
                reviewable_id: z.number(),
                streak: z.number(),
                next_review: z.nullable(z.string()),
                times_studied: z.nullish(z.number()),
                accuracy: z.nullish(z.number()),
                is_recurring_mastered: z.nullish(z.boolean()),
                complete: z.nullish(z.boolean()),
                updated_at: z.nullish(z.string()),
            }),
        }),
    ),
});

/** The user's review of an item, or null if it isn't in their reviews. */
export async function fetchReview(item: Item): Promise<ReviewState | null> {
    const [review] = await fetchReviewsFor([item]);
    return review ?? null;
}

/** Items per request: Bunpro's own app sends a page's worth; this stays modest. */
const HYDRATE_CHUNK = 100;

/**
 * The user's reviews of these items (only those in their reviews), in requests
 * of HYDRATE_CHUNK items: the size follows the items asked for, not the
 * user's whole review list.
 */
export async function fetchReviewsFor(
    items: { type: ReviewableType; id: number }[],
): Promise<
    (ReviewState & { reviewableType: ReviewableType; reviewableId: number })[]
> {
    const out: (ReviewState & {
        reviewableType: ReviewableType;
        reviewableId: number;
    })[] = [];
    for (let i = 0; i < items.length; i += HYDRATE_CHUNK) {
        const chunk = items.slice(i, i + HYDRATE_CHUNK);
        const raw = await bunproRequest<unknown>(
            "POST",
            "/reviews/hydrate_reviewables",
            {
                reviewables: chunk.map((item) => [item.type, item.id]),
            },
        );
        const parsed = HydrateResponse.safeParse(raw);
        if (!parsed.success) {
            throw new BunproError(
                "Bunpro's review data has an unexpected format.",
            );
        }
        const wanted = new Set(chunk.map((item) => `${item.type}:${item.id}`));
        for (const record of parsed.data.data) {
            const a = record.attributes;
            const key = `${a.reviewable_type}:${a.reviewable_id}`;
            if (!wanted.has(key)) continue;
            // "Remove from reviews" keeps the record with complete: false
            // (stage 0, no next review); Bunpro's own counts skip those too.
            if (a.complete === false) continue;
            out.push({
                id: Number(record.id),
                reviewableType: a.reviewable_type as ReviewableType,
                reviewableId: a.reviewable_id,
                streak: a.streak,
                nextReview: a.next_review,
                timesStudied: a.times_studied ?? 0,
                accuracy: a.accuracy ?? 100,
                recurringMastered: a.is_recurring_mastered ?? false,
                updatedAt: a.updated_at ? Date.parse(a.updated_at) : null,
            });
        }
    }
    return out;
}

export const itemLink = (item: Item) =>
    `https://bunpro.jp/${ITEM_PATHS[item.type].page}/${encodeURIComponent(item.slug)}`;
