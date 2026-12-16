/** Bunpro's history: the last 24 hours and the last session, each answer once. */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { answeredElsewhere, resetWorld, world } from "./fakes/world";
import { load } from "./load";

const NOW = new Date(2026, 11, 13, 10, 0).getTime();
const HOUR = Math.floor(NOW / 3600e3) * 3600e3;
/** A session later than any hour's own (the fake's default). */
const LATER = Number.MAX_SAFE_INTEGER;

let fetchHistory: typeof import("@/bunpro/history").fetchHistory;

beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    resetWorld();
    await load();
    ({ fetchHistory } = await import("@/bunpro/history"));
});

const BOTH = { lastSession: true, last24h: true };
const ONLY_24H = { lastSession: false, last24h: true };
const ONLY_SESSION = { lastSession: true, last24h: false };

describe("Bunpro's history", () => {
    it("reads both routes", async () => {
        await fetchHistory();
        expect(world().historyFetches).toBe(2);
    });

    it("lists an answer of the last session within the 24 hours once, from both", async () => {
        answeredElsewhere(20, 1, true);
        expect(await fetchHistory()).toEqual([
            {
                reviewId: 200,
                correct: true,
                hour: HOUR - 3600e3,
                sources: BOTH,
            },
        ]);
    });

    it("tags the last session's answers with both and the rest of the 24 hours with their own", async () => {
        answeredElsewhere(20, 1, true);
        answeredElsewhere(20, 1, false);
        answeredElsewhere(20, 2, true);
        // Newest hour first; in an hour the misses, then the correct ones.
        expect(await fetchHistory()).toEqual([
            {
                reviewId: 200,
                correct: false,
                hour: HOUR - 3600e3,
                sources: BOTH,
            },
            {
                reviewId: 200,
                correct: true,
                hour: HOUR - 3600e3,
                sources: BOTH,
            },
            {
                reviewId: 200,
                correct: true,
                hour: HOUR - 2 * 3600e3,
                sources: ONLY_24H,
            },
        ]);
    });

    it("lists the answers of two entries alike in one hour of both routes twice", async () => {
        answeredElsewhere(20, 1, true);
        answeredElsewhere(20, 1, true, 1);
        expect(await fetchHistory()).toEqual([
            {
                reviewId: 200,
                correct: true,
                hour: HOUR - 3600e3,
                sources: BOTH,
            },
            {
                reviewId: 200,
                correct: true,
                hour: HOUR - 3600e3,
                sources: ONLY_24H,
            },
        ]);
    });

    it("lists a last session older than the 24 hours apart from them", async () => {
        answeredElsewhere(20, 1, true);
        answeredElsewhere(20, 30, false, LATER);
        expect(await fetchHistory()).toEqual([
            {
                reviewId: 200,
                correct: true,
                hour: HOUR - 3600e3,
                sources: ONLY_24H,
            },
            {
                reviewId: 200,
                correct: false,
                hour: HOUR - 30 * 3600e3,
                sources: ONLY_SESSION,
            },
        ]);
    });

    it("keeps the answers of a session begun before the 24 hours that the 24 hours don't list", async () => {
        answeredElsewhere(20, 1, true, LATER);
        answeredElsewhere(20, 30, false, LATER);
        expect(await fetchHistory()).toEqual([
            {
                reviewId: 200,
                correct: true,
                hour: HOUR - 3600e3,
                sources: BOTH,
            },
            {
                reviewId: 200,
                correct: false,
                hour: HOUR - 30 * 3600e3,
                sources: BOTH,
            },
        ]);
    });

    it.each(["/summary/last_24_hours", "/summary/last_session"])(
        "fails if %s does",
        async (path) => {
            answeredElsewhere(20, 1, true);
            world().failPaths.set(path, 500);
            await expect(fetchHistory()).rejects.toThrow();
        },
    );

    it("fails if the session ids are missing", async () => {
        world().historyReply = { history_objects: [] };
        await expect(fetchHistory()).rejects.toThrow(
            "Bunpro's history has an unexpected format.",
        );
    });
});
