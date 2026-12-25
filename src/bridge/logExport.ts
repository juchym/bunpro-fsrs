/** The file the Log's Export saves: its name and its content, both pure. */
import type { LogEntry } from "@/storage";

type Stats = NonNullable<LogEntry["stats"]>[number];

const iso = (ms: number | null) =>
    ms === null ? null : new Date(ms).toISOString();

/** `convert` on both sides of an event; a side that is null or absent stays so. */
const sides = <T, U>(
    { before, after }: { before: T | null; after?: T | null | undefined },
    convert: (value: T) => U,
) => {
    const each = (value: T | null) => (value === null ? null : convert(value));
    return {
        before: each(before),
        ...(after === undefined ? {} : { after: each(after) }),
    };
};

const statsOf = ({ item, reviewId, review, card }: Stats) => ({
    item,
    reviewId,
    review: sides(review, (state) => ({
        ...state,
        updatedAt: iso(state.updatedAt),
        // Reviews stored by older versions don't have it.
        ...(state.startedAt === undefined
            ? {}
            : { startedAt: iso(state.startedAt) }),
    })),
    card: sides(card, (stats) => ({ ...stats, due: iso(stats.due) })),
});

/**
 * Every time as an ISO string, so the file reads on its own. What the Recover
 * button needs is left out.
 */
export const logExport = (
    entries: readonly LogEntry[],
    version: string,
    now: number,
) => ({
    script: "bunpro-fsrs",
    version,
    exportedAt: iso(now),
    entries: entries.map(({ id, at, kind, text, stats }) => ({
        id,
        at: iso(at),
        kind,
        text,
        ...(stats ? { stats: stats.map(statsOf) } : {}),
    })),
});

/** Named after the local date. */
export function exportName(now: number): string {
    const date = new Date(now);
    const two = (n: number) => String(n).padStart(2, "0");
    return `bunpro-fsrs-log-${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}.json`;
}
