/**
 * Bunpro's history of answers: review answers, a miss and its wrap-up as
 * one (checked 2026-12-15 against Anki's review log), and self-study sentence
 * answers, which have their own ids. Only the review answers are read. The
 * last 24 hours and the last session are both read: the session may reach
 * back further, and each can be switched off in Experiments (storage.ts).
 */
import * as z from "@/schema";

import { bunproRequest, BunproChangedError } from "./api";

/** One answer in Bunpro's history. */
export interface HistoryEntry {
    reviewId: number;
    /** False for a miss (answered again in its wrap-up). */
    correct: boolean;
    /** The hour it's filed under, ms: Bunpro rounds down to the hour. */
    hour: number;
    /**
     * The routes it was listed by. An answer of the last session that is also
     * in the last 24 hours has both set (it is one answer, listed once).
     */
    sources: { lastSession: boolean; last24h: boolean };
}

/**
 * Both routes answer alike; of `review_sessions` (XP and the like) only the
 * ids are read, to tell whether the last session lies within the 24 hours.
 */
const HistoryResponse = z.object({
    review_sessions: z.object({ data: z.array(z.object({ id: z.string() })) }),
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

/** What one route lists: its review answers and its session ids. */
interface Listed {
    entries: { reviewId: number; correct: boolean; hour: number }[];
    sessions: string[];
}

async function fetchHistoryOf(route: string): Promise<Listed> {
    const parsed = HistoryResponse.safeParse(
        await bunproRequest<unknown>("GET", `/summary/${route}`),
    );
    if (!parsed.success)
        throw new BunproChangedError(
            "Bunpro's history has an unexpected format.",
        );
    // Other types (self-study, and whatever Bunpro adds) have ids of their own.
    const reviews = parsed.data.history_objects.filter(
        (o) => o.type === "review",
    );
    const entries = reviews.map((o) => {
        const hour = parseTime(o.time);
        if (hour === null)
            throw new BunproChangedError(
                "Bunpro's history has an unexpected time.",
            );
        return { reviewId: o.id, correct: o.status, hour };
    });
    return {
        entries,
        sessions: parsed.data.review_sessions.data.map((s) => s.id),
    };
}

type Entry = Listed["entries"][number];

const sameAnswer = (a: Entry, b: Entry) =>
    a.reviewId === b.reviewId && a.correct === b.correct && a.hour === b.hour;

/** Bunpro's order: newest hour first, in an hour the misses before the correct ones. */
const byBunproOrder = (a: HistoryEntry, b: HistoryEntry) =>
    b.hour - a.hour || Number(a.correct) - Number(b.correct);

/**
 * The answers of the last 24 hours and of the last session, each once and
 * tagged with where it was listed. If the last session lies within the 24
 * hours (all its ids are among theirs), its answers are also among the 24
 * hours' entries: each is taken out of those, once, and tagged with both.
 * Otherwise the session is an older one and the two lists are different answers.
 * Newest hour first; within an hour the misses come first, then the correct
 * ones: Bunpro's own order.
 *
 * Known gap: a session that began over 24 hours ago and ended within them is
 * in the 24 hours' sessions, but its older answers may not be among their
 * entries; they are then told by the totals alone, as older answers.
 */
export async function fetchHistory(): Promise<HistoryEntry[]> {
    const [recent, session] = await Promise.all([
        fetchHistoryOf("last_24_hours"),
        fetchHistoryOf("last_session"),
    ]);
    const within = session.sessions.every((id) => recent.sessions.includes(id));
    const rest = [...recent.entries];
    const lastSession: HistoryEntry[] = session.entries.map((entry) => {
        if (within) {
            const same = rest.findIndex((other) => sameAnswer(entry, other));
            if (same >= 0) rest.splice(same, 1);
        }
        return { ...entry, sources: { lastSession: true, last24h: within } };
    });
    const last24h: HistoryEntry[] = rest.map((entry) => ({
        ...entry,
        sources: { lastSession: false, last24h: true },
    }));
    return [...lastSession, ...last24h].sort(byBunproOrder);
}
