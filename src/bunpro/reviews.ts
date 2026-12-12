/** The kinds of Bunpro item that have reviews. */
export const REVIEWABLE_TYPES = ["Vocab", "GrammarPoint"] as const;
export type ReviewableType = (typeof REVIEWABLE_TYPES)[number];

export const isReviewableType = (value: string): value is ReviewableType =>
    (REVIEWABLE_TYPES as readonly string[]).includes(value);
