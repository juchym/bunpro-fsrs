/** Pairing Bunpro's history with Anki's answers: pure, so tested with plain objects. */
import { describe, expect, it } from "vitest";

import type { HistoryEntry } from "@/bunpro/history";
import { unpairedEntries } from "@/bridge/pairing";

const entry = (hour: number, correct = true): HistoryEntry => ({
    reviewId: 10,
    hour,
    correct,
    sources: { lastSession: true, last24h: true },
});

describe("the history entries Anki has no answer for", () => {
    it("is all of them without rows", () => {
        const entries = [entry(30), entry(20, false)];
        expect(unpairedEntries(entries, [])).toEqual(entries);
    });

    it("is none without entries", () => {
        expect(unpairedEntries([], [{ id: 30, ease: 3 }])).toEqual([]);
    });

    it("pairs from the newest answer, with the newest entry", () => {
        expect(
            unpairedEntries(
                [entry(30), entry(20), entry(10)],
                [{ id: 35, ease: 3 }],
            ),
        ).toEqual([entry(20), entry(10)]);
    });

    it("pairs an answer only with an entry at or before it", () => {
        expect(
            unpairedEntries(
                [entry(30), entry(20), entry(10)],
                [{ id: 20, ease: 3 }],
            ),
        ).toEqual([entry(30), entry(10)]);
    });

    it("prefers the entry with the same result", () => {
        expect(
            unpairedEntries(
                [entry(30), entry(20, false)],
                [
                    { id: 24, ease: 1 },
                    { id: 25, ease: 3 },
                ],
            ),
        ).toEqual([entry(30)]);
        expect(
            unpairedEntries(
                [entry(30, false), entry(20)],
                [{ id: 35, ease: 3 }],
            ),
        ).toEqual([entry(30, false)]);
    });

    it("falls back to the newest entry when no result matches", () => {
        expect(
            unpairedEntries(
                [entry(30), entry(20)],
                [
                    { id: 34, ease: 1 },
                    { id: 35, ease: 3 },
                ],
            ),
        ).toEqual([entry(20)]);
    });

    it("pairs nothing for an answer older than every entry", () => {
        expect(unpairedEntries([entry(30)], [{ id: 29, ease: 3 }])).toEqual([
            entry(30),
        ]);
    });

    it("pairs nothing for an answer once the entries are used", () => {
        expect(
            unpairedEntries(
                [entry(30)],
                [
                    { id: 31, ease: 3 },
                    { id: 32, ease: 3 },
                ],
            ),
        ).toEqual([]);
    });

    it("orders the rows by ID", () => {
        expect(
            unpairedEntries(
                [entry(30, false), entry(20)],
                [
                    { id: 41, ease: 3 },
                    { id: 40, ease: 1 },
                ],
            ),
        ).toEqual([entry(20)]);
    });

    it("counts a Good after an Again as a miss", () => {
        expect(
            unpairedEntries(
                [entry(30), entry(20, false)],
                [
                    { id: 31, ease: 1 },
                    { id: 32, ease: 3 },
                ],
            ),
        ).toEqual([entry(30)]);
    });

    it("counts a Good after a Good as a pass", () => {
        expect(
            unpairedEntries(
                [entry(30), entry(20, false)],
                [
                    { id: 10, ease: 3 },
                    { id: 32, ease: 3 },
                ],
            ),
        ).toEqual([entry(20, false)]);
    });

    it("ignores reschedule rows, and an Again before one doesn't make a miss", () => {
        expect(
            unpairedEntries(
                [entry(30, false), entry(20)],
                [
                    { id: 31, ease: 1 },
                    { id: 32, ease: 0 },
                    { id: 33, ease: 3 },
                ],
            ),
        ).toEqual([entry(30, false)]);
    });
});
