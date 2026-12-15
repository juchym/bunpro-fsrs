/**
 * Bunpro's history of answers: review answers, a miss and its wrap-up as
 * one (checked 2026-12-15 against Anki's review log), and self-study sentence
 * answers, which have their own ids. Only the review answers are read. It only
 * reaches back 24 hours, or to the last session if that is older.
 */
import * as z from "@/schema";

import { bunproRequest, BunproError } from "./api";

/** One answer in Bunpro's history. */
export interface HistoryEntry {
    reviewId: number;
    /** False for a miss (answered again in its wrap-up). */
    correct: boolean;
    /** The hour it's filed under, ms: Bunpro rounds down to the hour. */
    hour: number;
}

/** Both routes answer alike; `review_sessions` (XP and the like) isn't read. */
const HistoryResponse = z.object({
    history_objects: z.array(
        z.object({
            id: z.number(),
            type: z.string(),
            status: z.boolean(),
            time: z.string(),
        }),
    ),
});

/** "2026-12-15 12:00:00 +0000" → ms; null if it's not that format. */
function parseTime(time: string): number | null {
    const m = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) ([+-])(\d\d)(\d\d)$/.exec(
        time,
    );
    if (!m) return null;
    const ms = Date.parse(`${m[1]}T${m[2]}${m[3]}${m[4]}:${m[5]}`);
    return Number.isNaN(ms) ? null : ms;
}

async function fetchHistoryOf(route: string): Promise<HistoryEntry[]> {
    const parsed = HistoryResponse.safeParse(
        await bunproRequest<unknown>("GET", `/summary/${route}`),
    );
    if (!parsed.success)
        throw new BunproError("Bunpro's history has an unexpected format.");
    // Other types (self-study, and whatever Bunpro adds) have ids of their own.
    const reviews = parsed.data.history_objects.filter(
        (o) => o.type === "review",
    );
    return reviews.map((o) => {
        const hour = parseTime(o.time);
        if (hour === null)
            throw new BunproError("Bunpro's history has an unexpected time.");
        return { reviewId: o.id, correct: o.status, hour };
    });
}

/**
 * The answers of the last 24 hours, or, if there were none at all, of the
 * last session (which is then older than 24 hours, so the two never overlap).
 * Newest hour first; within an hour the misses come first, then the correct
 * ones, each newest first: that's Bunpro's own order.
 */
export async function fetchHistory(): Promise<HistoryEntry[]> {
    const recent = await fetchHistoryOf("last_24_hours");
    return recent.length > 0 ? recent : fetchHistoryOf("last_session");
}
