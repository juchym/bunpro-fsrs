/** The shape and name of the file the Log's Export saves. */
import { describe, expect, it } from "vitest";

import { exportName, logExport } from "@/bridge/logExport";
import type { LogEntry } from "@/storage";

const AT = Date.UTC(2026, 11, 13, 10, 0);
const iso = (ms: number) => new Date(ms).toISOString();

const review = {
    id: 10,
    item: { type: "Vocab" as const, id: 1 },
    streak: 5,
    nextReview: iso(AT),
    timesStudied: 11,
    accuracy: 90,
    recurringMastered: false,
    updatedAt: AT - 2000,
    startedAt: AT - 3000,
};
const card = {
    cardId: 7,
    type: "review",
    queue: 2,
    interval: 3,
    ease: 2500,
    reps: 4,
    lapses: 0,
    due: AT + 1000,
    memory: null,
};
const item = { type: "Vocab" as const, id: 1 };

const exported = (entry: LogEntry) =>
    logExport([entry], "1.2.3", AT + 5000).entries[0];

describe("logExport", () => {
    const entry: LogEntry = { id: 3, at: AT, kind: "ok", text: "t" };

    it("says what made it, and when", () => {
        expect(logExport([], "1.2.3", AT)).toEqual({
            script: "bunpro-fsrs",
            version: "1.2.3",
            exportedAt: iso(AT),
            entries: [],
        });
    });

    it("has every time of both sides of the statistics as a string", () => {
        const stats = [
            {
                item,
                reviewId: 10,
                review: {
                    before: review,
                    after: { ...review, updatedAt: null, startedAt: null },
                },
                card: { before: card, after: { ...card, due: null } },
            },
        ];
        const reviewOut = {
            ...review,
            updatedAt: iso(AT - 2000),
            startedAt: iso(AT - 3000),
        };
        expect(exported({ ...entry, stats })).toStrictEqual({
            id: 3,
            at: iso(AT),
            kind: "ok",
            text: "t",
            stats: [
                {
                    item,
                    reviewId: 10,
                    review: {
                        before: reviewOut,
                        after: {
                            ...reviewOut,
                            updatedAt: null,
                            startedAt: null,
                        },
                    },
                    card: {
                        before: { ...card, due: iso(AT + 1000) },
                        after: { ...card, due: null },
                    },
                },
            ],
        });
    });

    it("keeps a side that is null or absent so, and an old review as it is", () => {
        const { startedAt: _, ...old } = review;
        const stats = [
            {
                item,
                reviewId: 10,
                review: { before: old },
                card: { before: null, after: null },
            },
        ];
        expect(exported({ ...entry, stats })?.stats).toStrictEqual([
            {
                item,
                reviewId: 10,
                review: { before: { ...old, updatedAt: iso(AT - 2000) } },
                card: { before: null, after: null },
            },
        ]);
    });

    it("leaves out what Recover needs, and statistics an entry lacks", () => {
        const recover = {
            kind: "wrapup" as const,
            reviewId: 10,
            item,
            name: "銀行",
            counts: { studied: 10, misses: 1 },
        };
        expect(exported({ ...entry, recover })).toStrictEqual({
            id: 3,
            at: iso(AT),
            kind: "ok",
            text: "t",
        });
    });

    it("is named after the local date", () => {
        expect(exportName(new Date(2027, 0, 5, 0, 30).getTime())).toBe(
            "bunpro-fsrs-log-2027-01-05.json",
        );
        expect(exportName(new Date(2026, 11, 13, 23, 30).getTime())).toBe(
            "bunpro-fsrs-log-2026-12-13.json",
        );
    });
});
