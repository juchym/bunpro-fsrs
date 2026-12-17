/** An answer request on its way to Bunpro is marked, so syncing leaves its review alone. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
    DAY0,
    D,
    H,
    resetOnBunpro,
    resetWorld,
    setup,
    world,
} from "./fakes/world";
import { load } from "./load";

let t: Awaited<ReturnType<typeof load>>;
const NOW = new Date(2026, 11, 13, 10, 0).getTime();

beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    resetWorld();
    t = await load();
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

const answers = () => world().anki.filter((a) => a.startsWith("answer"));
const tokens = async () => (await t.loadInflight()).map((m) => m.token);

/** gp 23 (review 230) has an answer given elsewhere on Bunpro: 6 answered, the stub knows 5. */
const answeredOnBunpro = () =>
    setup([
        {
            gp: 23,
            studied: 6,
            acc: 100,
            counts: "5/0",
            due: DAY0 + 3,
            next: NOW + 3 * D,
        },
    ]);

/** Another tab, as if open: holds its lock for good. */
const openTab = (tab: string) =>
    void navigator.locks.request(
        `bunpro-fsrs-tab-${tab}`,
        () => new Promise(() => undefined),
    );

describe("marking an answer request", () => {
    it("saves a marker for the tab, and clears it when the request failed", async () => {
        await t.markInflight("a", 230);
        expect(await t.loadInflight()).toMatchObject([
            { token: "a", reviewId: 230, at: NOW },
        ]);
        await t.endInflight("a");
        expect(await t.loadInflight()).toEqual([]);
    });

    it("saves none with no link to Anki", async () => {
        world().gm.delete("ankiLink");
        await t.markInflight("a", 230);
        expect(await t.loadInflight()).toEqual([]);
    });

    it("saves none where the browser has no Web Locks", async () => {
        vi.stubGlobal("navigator", {});
        await t.markInflight("a", 230);
        expect(await t.loadInflight()).toEqual([]);
    });

    it("saves none where the browser refuses the lock", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        vi.stubGlobal("navigator", {
            locks: { request: () => Promise.reject(new Error("sandboxed")) },
        });
        await t.markInflight("a", 230);
        expect(await t.loadInflight()).toEqual([]);
        expect(warn).toHaveBeenCalledWith(
            "[bunpro-fsrs] no Web Lock for this tab",
            expect.any(Error),
        );
    });

    it("holds one lock for the page, however many answers", async () => {
        await t.markInflight("a", 230);
        await t.markInflight("b", 230);
        const tabs = new Set((await t.loadInflight()).map((m) => m.tab));
        expect(tabs.size).toBe(1);
    });
});

describe("syncing while an answer is in flight", () => {
    it("leaves the review alone: the answer isn't taken for one given elsewhere", async () => {
        answeredOnBunpro();
        await t.markInflight("a", 230);
        await t.full();
        expect(answers()).toEqual([]);
        expect(await t.loadAnswers()).toEqual([]);
        expect(world().anki).toEqual([]);
    });

    it("sees the answer once, when its reply comes", async () => {
        answeredOnBunpro();
        await t.markInflight("a", 230);
        await t.full();
        t.forwardAnswer({ reviewId: 230, correct: true, at: NOW, token: "a" });
        await t.settled();
        expect(answers()).toEqual(["answer 2300 3"]);
        expect(await tokens()).toEqual([]);
        await t.full();
        expect(answers()).toEqual(["answer 2300 3"]);
    });

    it("takes the answer and ends the flight in one step", async () => {
        await t.markInflight("a", 230);
        world().ankiDown = true;
        t.forwardAnswer({ reviewId: 230, correct: true, at: NOW, token: "a" });
        await t.settled();
        expect(await tokens()).toEqual([]);
        expect((await t.loadAnswers()).map((a) => a.reviewId)).toEqual([230]);
    });

    it("finds no reset", async () => {
        setup([
            {
                gp: 24,
                studied: 10,
                counts: "10/1",
                due: DAY0 + 3,
                next: NOW + 3 * D,
            },
        ]);
        resetOnBunpro(24, NOW - H);
        await t.markInflight("a", 240);
        await t.full();
        expect(world().anki).toEqual([]);
        await t.endInflight("a");
        await t.full();
        expect(world().anki).not.toEqual([]);
    });

    it("queues no Again for a miss given here, still in wrap-up", async () => {
        setup([
            {
                gp: 20,
                misses: 1,
                studied: 11,
                acc: 82,
                counts: "10/1",
                due: DAY0 + 3,
                next: NOW - H,
            },
        ]);
        await t.markInflight("a", 200);
        await t.full();
        expect(await t.loadAnswers()).toEqual([]);
        expect(answers()).toEqual([]);
    });

    it("leaves the other items to their sync", async () => {
        setup([
            {
                gp: 23,
                studied: 6,
                acc: 100,
                counts: "5/0",
                due: DAY0 + 3,
                next: NOW + D,
            },
            {
                gp: 25,
                studied: 6,
                acc: 100,
                counts: "5/0",
                due: DAY0 + 3,
                next: NOW + D,
            },
        ]);
        await t.markInflight("a", 230);
        await t.full();
        expect(answers()).toEqual(["answer 2500 3"]);
    });

    it("waits for every answer in flight for the item, each ending on its own", async () => {
        answeredOnBunpro();
        await t.markInflight("a", 230);
        await t.markInflight("b", 230);
        t.forwardAnswer({ reviewId: 230, correct: true, at: NOW, token: "a" });
        await t.settled();
        expect(await tokens()).toEqual(["b"]);
        world().anki.length = 0;
        await t.full();
        expect(world().anki).toEqual([]);
        await t.endInflight("b");
        await t.full();
        expect(world().anki).toEqual([]);
    });

    it("tells which reviews are in flight when several are", async () => {
        await t.markInflight("a", 230);
        await t.markInflight("b", 250);
        expect(await t.isInflight(230)).toBe(true);
        expect(await t.isInflight(250)).toBe(true);
        expect(await t.isInflight(270)).toBe(false);
    });

    it("respects the marker of another open tab", async () => {
        answeredOnBunpro();
        openTab("other");
        await t.saveInflight({
            token: "x",
            reviewId: 230,
            tab: "other",
            at: NOW,
        });
        await t.full();
        expect(answers()).toEqual([]);
        expect(await tokens()).toEqual(["x"]);
    });

    it("ignores and deletes the marker of a tab that closed, and finds the answer", async () => {
        answeredOnBunpro();
        await t.saveInflight({
            token: "x",
            reviewId: 230,
            tab: "closed",
            at: NOW,
        });
        await t.full();
        expect(answers()).toEqual(["answer 2300 3"]);
        expect(await tokens()).toEqual([]);
    });

    it("deletes the markers of closed tabs for other items too", async () => {
        answeredOnBunpro();
        openTab("alive");
        await t.saveInflight({
            token: "x",
            reviewId: 999,
            tab: "closed",
            at: NOW,
        });
        await t.saveInflight({
            token: "y",
            reviewId: 999,
            tab: "alive",
            at: NOW,
        });
        await t.full();
        expect(await tokens()).toEqual(["y"]);
    });

    it("takes every marker for abandoned where the browser has no Web Locks", async () => {
        answeredOnBunpro();
        await t.saveInflight({
            token: "x",
            reviewId: 230,
            tab: "any",
            at: NOW,
        });
        vi.stubGlobal("navigator", {});
        await t.full();
        expect(answers()).toEqual(["answer 2300 3"]);
        expect(await tokens()).toEqual([]);
    });
});
