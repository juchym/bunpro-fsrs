/** One item and the user's review of it. */
import * as z from "@/schema";

import { bunproRequest, BunproChangedError } from "./api";
import { isReviewableType, type ReviewableType } from "./reviews";
import { chunks } from "@/util";

/** A Bunpro item: what a review and a stub belong to. */
export interface ItemRef {
    type: ReviewableType;
    id: number;
}

/** "GrammarPoint:12": an item as a map key. */
export const itemKey = (item: ItemRef) => `${item.type}:${item.id}`;

export interface Item extends ItemRef {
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
        const slug = new RegExp(`^/${paths.page}/([^/?#]+)`).exec(path)?.[1];
        if (slug !== undefined)
            return {
                type: type as ReviewableType,
                slug: decodeURIComponent(slug),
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
        throw new BunproChangedError(
            "Bunpro's item data has an unexpected format.",
        );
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
    item: ItemRef;
    streak: number;
    /** ISO time; null if Bunpro has none. */
    nextReview: string | null;
    timesStudied: number;
    /** Percent, 0–100. */
    accuracy: number;
    /** Master+: at Master, comes back about 242½ days after it was last raised there, whatever Anki says. */
    recurringMastered: boolean;
    /** When Bunpro last changed the review (an answer or a stage change), ms; null if not given. */
    updatedAt: number | null;
    /**
     * When Bunpro last started the review over, ms; null if not given. Reset
     * and master set it to the moment of the action; answering and setting a
     * stage by hand don't (checked live 2026-12-16).
     */
    startedAt: number | null;
    /**
     * `review_misses`: wrong answers Bunpro hasn't closed with a passed
     * wrap-up yet (not a lifetime count). It stays when the session is left,
     * so above 0 the item is mid-wrap-up, finished or not.
     */
    pendingMisses: number;
    /**
     * `is_fsrs`: Bunpro schedules this review with its own FSRS, so the script
     * leaves it alone. Per review, not an account setting.
     */
    fsrs: boolean;
}

/** A review record as Bunpro sends it (`data` of hydrate, `quiz_index`'s lists). */
export const ReviewRecord = z.object({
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
        started_studying_at: z.nullish(z.string()),
        review_misses: z.nullish(z.number()),
        is_fsrs: z.nullish(z.boolean()),
    }),
});

const HydrateResponse = z.object({ data: z.array(ReviewRecord) });

/**
 * "Remove from reviews" keeps the record with complete: false (stage 0, no
 * next review); Bunpro's own counts skip those too.
 */
const isRemoved = (record: z.infer<typeof ReviewRecord>): boolean =>
    record.attributes.complete === false;

/** The record's review, or null if it isn't one of a reviewable type or isn't in the user's reviews. */
export function readReview(
    record: z.infer<typeof ReviewRecord>,
): ReviewState | null {
    return isRemoved(record) ? null : readRecord(record);
}

/** The record's review, removed from reviews or not; null if it isn't of a reviewable type. */
function readRecord(record: z.infer<typeof ReviewRecord>): ReviewState | null {
    const a = record.attributes;
    if (!isReviewableType(a.reviewable_type)) return null;
    return {
        id: Number(record.id),
        item: { type: a.reviewable_type, id: a.reviewable_id },
        streak: a.streak,
        nextReview: a.next_review,
        timesStudied: a.times_studied ?? 0,
        accuracy: a.accuracy ?? 100,
        recurringMastered: a.is_recurring_mastered ?? false,
        updatedAt: a.updated_at ? Date.parse(a.updated_at) : null,
        startedAt: a.started_studying_at
            ? Date.parse(a.started_studying_at)
            : null,
        pendingMisses: a.review_misses ?? 0,
        fsrs: a.is_fsrs ?? false,
    };
}

/**
 * The review `reviewId` in a reply to a change, removed from reviews or not;
 * null if the reply isn't shaped like hydrate's or lacks it.
 */
export function reviewInReply(
    reply: unknown,
    reviewId: number,
): ReviewState | null {
    const parsed = HydrateResponse.safeParse(reply);
    if (!parsed.success) return null;
    const record = parsed.data.data.find((r) => Number(r.id) === reviewId);
    return record ? readRecord(record) : null;
}

/** The user's review of an item, or null if it isn't in their reviews. */
export async function fetchReview(item: Item): Promise<ReviewState | null> {
    return (await fetchReviewsFor([item])).at(0) ?? null;
}

/** Items per request: Bunpro's own app sends a page's worth; this stays modest. */
const HYDRATE_CHUNK = 100;

/** Bunpro's record of an item, and whether the user removed it from their reviews. */
export interface ReviewFound {
    review: ReviewState;
    removed: boolean;
}

/**
 * The user's reviews of these items (only those in their reviews), in requests
 * of HYDRATE_CHUNK items: the size follows the items asked for, not the
 * user's whole review list.
 */
export async function fetchReviewsFor(
    items: ItemRef[],
): Promise<ReviewState[]> {
    const found = await fetchRecordsFor(items);
    return found.flatMap((f) => (f.removed ? [] : [f.review]));
}

/**
 * Like fetchReviewsFor, but also the items removed from reviews (Bunpro keeps
 * their record), so that those can be told from items it has no record of.
 */
export async function fetchRecordsFor(
    items: ItemRef[],
): Promise<ReviewFound[]> {
    const out: ReviewFound[] = [];
    for (const chunk of chunks(items, HYDRATE_CHUNK)) {
        const raw = await bunproRequest<unknown>(
            "POST",
            "/reviews/hydrate_reviewables",
            {
                reviewables: chunk.map((item) => [item.type, item.id]),
            },
        );
        const parsed = HydrateResponse.safeParse(raw);
        if (!parsed.success) {
            throw new BunproChangedError(
                "Bunpro's review data has an unexpected format.",
            );
        }
        const wanted = new Set(chunk.map(itemKey));
        for (const record of parsed.data.data) {
            const review = readRecord(record);
            if (review && wanted.has(itemKey(review.item)))
                out.push({ review, removed: isRemoved(record) });
        }
    }
    return out;
}

const pageUrl = (type: ReviewableType, ref: string) =>
    `https://bunpro.jp/${ITEM_PATHS[type].page}/${ref}`;

export const itemLink = (item: Item) =>
    pageUrl(item.type, encodeURIComponent(item.slug));

/** The item's page when only its ID is known: Bunpro takes it in place of the slug. */
export const itemPageById = ({ type, id }: ItemRef) =>
    pageUrl(type, String(id));
