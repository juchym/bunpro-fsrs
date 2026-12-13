/** syncDue: Bunpro follows Anki one way, by three rules. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
    D,
    DAY0,
    H,
    countsJson,
    dayStart,
    expectedStage,
    resetWorld,
    review,
    setup,
    stub,
    world,
} from "./fakes/world";
import { load, texts } from "./load";

let t: Awaited<ReturnType<typeof load>>;
const NOW = new Date(2026, 11, 13, 10, 0).getTime();

beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    resetWorld();
    t = await load();
});
afterEach(() => vi.useRealTimers());

const answers = () => world().anki.filter((a) => a.startsWith("answer"));

describe("rule 1: due in Anki → due on Bunpro", () => {
    it("lowers an item Bunpro shows later by one stage, due now", async () => {
        setup([{ gp: 1, isDue: true, next: NOW + D }]);
        const out = await t.quick();
        expect(review(1).streak).toBe(4);
        expect(review(1).next!).toBeLessThanOrEqual(Date.now());
        expect(texts(out)).toContain("Made 1 item due");
        expect(world().refreshes).toBe(1);
    });

    it("leaves an item due in both", async () => {
        setup([{ gp: 2, isDue: true, next: NOW - H }]);
        await t.quick();
        expect(world().bunpro).toEqual([]);
        expect(world().refreshes).toBe(0);
    });

    it("reports an item already at stage 0 instead", async () => {
        setup([{ gp: 3, streak: 0, isDue: true, next: NOW + H }]);
        const out = await t.quick();
        expect(world().bunpro).toEqual([]);
        expect(texts(out)).toContain("gp3 (already at stage 0)");
    });

    it("goes by Anki's is:due only, not the calendar date", async () => {
        // After midnight, before the 4 AM rollover: the stub is due on Anki's next day.
        vi.setSystemTime(new Date(2026, 11, 13, 0, 25));
        setup([
            { gp: 4, due: DAY0 + 1, isDue: false, next: Date.now() + 3 * H },
        ]);
        await t.full();
        expect(world().bunpro).toEqual([]);
    });
});

describe("rule 2: not due in Anki → not due on Bunpro", () => {
    it("re-parks to the lowest stage released no earlier than Anki's day start", async () => {
        setup([{ gp: 5, due: DAY0 + 3, next: NOW - H }]);
        const out = await t.full();
        const stage = expectedStage(dayStart(DAY0 + 3));
        expect(review(5).streak).toBe(stage);
        expect(review(5).next!).toBeGreaterThanOrEqual(dayStart(DAY0 + 3));
        expect(texts(out)).toContain("Moved 1 item");
    });

    it("takes the next stage when Bunpro's 3 AM comes before Anki's 4 AM", async () => {
        // Anki wants it tomorrow at 4 AM (18 h): stage 3 (1 d) lands at 3 AM, an hour early.
        setup([{ gp: 6, streak: 2, due: DAY0 + 1, next: NOW - H }]);
        await t.full();
        expect(world().bunpro).toEqual(["set 60 3", "set 60 4"]);
        expect(review(6).next!).toBeGreaterThanOrEqual(dayStart(DAY0 + 1));
    });

    it("parks at most at stage 11 (never Master)", async () => {
        setup([{ gp: 7, due: DAY0 + 400, next: NOW - H }]);
        await t.full();
        expect(review(7).streak).toBe(11);
    });

    it("moves an item due after a learning step to the step's time or later", async () => {
        const step = Math.floor(NOW / 1000) + 3600;
        setup([{ gp: 8, queue: 1, due: step, next: NOW - H }]);
        await t.full();
        expect(review(8).next!).toBeGreaterThanOrEqual(step * 1000);
    });

    it("isn't applied by quick checks", async () => {
        setup([{ gp: 10, due: DAY0 + 3, next: NOW - H }]);
        await t.quick();
        expect(world().bunpro).toEqual([]);
    });

    describe("ahead of time, in the full check", () => {
        it("moves an item Bunpro releases within 70 min, before Anki wants it", async () => {
            setup([{ gp: 11, due: DAY0 + 1, next: NOW + 30 * 60e3 }]);
            await t.full();
            expect(review(11).next!).toBeGreaterThanOrEqual(dayStart(DAY0 + 1));
        });

        it("leaves one released later (a later full check gets it)", async () => {
            setup([{ gp: 12, due: DAY0 + 1, next: NOW + 2 * H }]);
            await t.full();
            expect(world().bunpro).toEqual([]);
        });

        it("leaves one Anki wants before Bunpro releases it", async () => {
            // Past Anki's 20-minute learn-ahead, so not due in Anki yet.
            const step = Math.floor(NOW / 1000) + 25 * 60;
            setup([{ gp: 13, queue: 1, due: step, next: NOW + 40 * 60e3 }]);
            await t.full();
            expect(world().bunpro).toEqual([]);
        });

        it("doesn't happen in quick checks", async () => {
            setup([{ gp: 14, due: DAY0 + 1, next: NOW + 30 * 60e3 }]);
            await t.quick();
            expect(world().bunpro).toEqual([]);
        });
    });
});

describe("rule 3: answers given elsewhere reach Anki", () => {
    it("brings in a correct answer as Good and records Bunpro's counts", async () => {
        setup([
            {
                gp: 20,
                studied: 11,
                acc: 90,
                counts: "10/1",
                due: DAY0 + 3,
                next: NOW + 3 * D,
            },
        ]);
        const out = await t.full();
        expect(answers()).toEqual(["answer 2000 3"]);
        expect(JSON.parse(stub(20).counts!)).toMatchObject({
            times_studied: 11,
            misses: 1,
        });
        expect(texts(out)).toContain(
            "an answer from another device sent to Anki (Good)",
        );
    });

    it("brings in a miss as Again, then Good for its wrap-up", async () => {
        setup([
            {
                gp: 21,
                studied: 11,
                acc: 81,
                counts: "10/1",
                due: DAY0 + 3,
                next: NOW + 3 * D,
            },
        ]);
        await t.full();
        expect(answers()).toEqual(["answer 2100 1", "answer 2100 3"]);
    });

    it("collapses several answers into one, with a warning", async () => {
        setup([
            {
                gp: 22,
                studied: 12,
                acc: 91,
                counts: "10/1",
                due: DAY0 + 3,
                next: NOW + 3 * D,
            },
        ]);
        const out = await t.full();
        expect(answers()).toEqual(["answer 2200 3"]);
        expect(out.find((r) => r.text.includes("2 answers"))?.kind).toBe(
            "warn",
        );
    });

    it("waits until the review has been unchanged on Bunpro for two minutes", async () => {
        setup([
            {
                gp: 23,
                studied: 6,
                acc: 100,
                counts: "5/0",
                updated: NOW - 30e3,
                due: DAY0 + 3,
                next: NOW + 3 * D,
            },
        ]);
        await t.full();
        expect(answers()).toEqual([]);
        review(23).updated = NOW - 3 * 60e3;
        await t.full();
        expect(answers()).toEqual(["answer 2300 3"]);
    });

    it("leaves a stub alone while one of its answers is waiting", async () => {
        setup([
            {
                gp: 24,
                studied: 6,
                acc: 100,
                counts: "5/0",
                due: DAY0 + 3,
                next: NOW + 3 * D,
            },
        ]);
        t.savePending([{ reviewId: 240, correct: true, at: NOW }]);
        world().refuse.add(2400); // open in Anki's reviewer: it stays waiting
        await t.full();
        expect(answers()).toEqual([]);
        world().refuse.clear();
        await t.full();
        // Sent once, as the browser's answer; not again as one from elsewhere.
        expect(answers()).toEqual(["answer 2400 3"]);
    });

    it("leaves a stub answered here while Bunpro was being asked", async () => {
        setup([
            {
                gp: 25,
                studied: 6,
                acc: 100,
                counts: "5/0",
                due: DAY0 + 3,
                next: NOW + 3 * D,
            },
        ]);
        world().onHydrate = () =>
            t.savePending([{ reviewId: 250, correct: true, at: NOW }]);
        world().refuse.add(2500); // so it stays waiting
        await t.full();
        expect(answers()).toEqual([]);
    });

    it("adopts Bunpro's counts without answering when the stub has none", async () => {
        setup([
            {
                gp: 26,
                studied: 9,
                acc: 88,
                counts: null,
                due: DAY0 + 4,
                next: NOW + 3 * D,
            },
        ]);
        await t.full();
        expect(answers()).toEqual([]);
        expect(world().anki).toEqual(["counts 2601 9/1"]);
    });

    it("treats unreadable counts (or 0.1.4's form) as none", async () => {
        setup([
            {
                gp: 27,
                studied: 9,
                acc: 88,
                rawCounts: "8/1 1797096693993",
                due: DAY0 + 4,
                next: NOW + 3 * D,
            },
            {
                gp: 28,
                studied: 9,
                acc: 88,
                rawCounts: '{"times_studied":"lots"}',
                due: DAY0 + 4,
                next: NOW + 3 * D,
            },
        ]);
        await t.full();
        expect(answers()).toEqual([]);
        expect(world().anki).toEqual(["counts 2701 9/1", "counts 2801 9/1"]);
    });

    it("reads counts whose quotes Anki's editor escaped", async () => {
        setup([
            {
                gp: 29,
                studied: 10,
                acc: 90,
                rawCounts: countsJson("10/1").replaceAll('"', "&quot;"),
                due: DAY0 + 4,
                next: NOW + 3 * D,
            },
        ]);
        await t.full();
        expect(world().anki).toEqual([]);
    });

    it("works out misses from truncated accuracy (61 of 90 shows 67%)", async () => {
        setup([
            {
                gp: 30,
                studied: 90,
                acc: 67,
                counts: "90/29",
                due: DAY0 + 4,
                next: NOW + 3 * D,
            },
        ]);
        await t.full();
        expect(world().anki).toEqual([]);
    });

    it("adopts lower Bunpro counts (a miss not counted yet) and keeps the capture time", async () => {
        const at = NOW - 60e3;
        setup([
            {
                gp: 31,
                studied: 5,
                acc: 100,
                counts: `6/1 ${at}`,
                due: DAY0 + 4,
                next: NOW + 3 * D,
            },
        ]);
        await t.full();
        expect(answers()).toEqual([]);
        expect(world().anki).toEqual([`counts 3101 5/0 ${at}`]);
    });
});

describe("problems", () => {
    it("reports an item no longer in the Bunpro reviews", async () => {
        setup([{ gp: 40, isDue: true, next: NOW + D }]);
        world().reviews.delete(40);
        const out = await t.full();
        expect(texts(out)).toContain(
            "gp40 (not in your Bunpro reviews any more",
        );
    });

    it("follows a new review of the same item", async () => {
        setup([{ gp: 41, isDue: true, next: NOW + D }]);
        review(41).id = 999;
        const out = await t.full();
        expect(stub(41).reviewId).toBe(999);
        expect(texts(out)).toContain("Bunpro gave it a new review");
    });

    it("goes on after one item fails", async () => {
        setup([
            { gp: 42, isDue: true, next: NOW + D },
            { gp: 43, isDue: true, next: NOW + D },
        ]);
        world().failSet.add(420);
        const out = await t.full();
        expect(review(43).streak).toBe(4);
        expect(texts(out)).toMatch(/gp42 \(/);
    });

    it("stops with a clear warning when the note type has no BunproCounts field", async () => {
        setup([{ gp: 44, isDue: true, next: NOW + D }]);
        stub(44).counts = undefined;
        const out = await t.full();
        expect(world().bunpro).toEqual([]);
        expect(texts(out)).toContain("has no BunproCounts field");
        // Automatic runs say so once.
        world().gm.set("syncLastFull", 0);
        expect(texts(await t.syncDue({ quiet: true }))).toBe("");
    });

    it("reports a manual sync that can't reach Anki", async () => {
        setup([{ gp: 45, isDue: true, next: NOW + D }]);
        world().ankiDown = true;
        const out = await t.full();
        expect(texts(out)).toContain("Couldn't sync: Can't reach AnkiConnect");
    });

    it("pauses for another Bunpro account", async () => {
        setup([{ gp: 46, isDue: true, next: NOW + D }]);
        world().userId = 2;
        const out = await t.full();
        expect(world().bunpro).toEqual([]);
        expect(texts(out)).toContain("signed in to Bunpro as user2");
    });
});

describe("runs", () => {
    it("a manual sync waits for a running one, then does its full check", async () => {
        setup([{ gp: 50, due: DAY0 + 5, next: NOW - H }]);
        world().gm.set("syncLastFull", Date.now());
        const auto = t.syncDue({ quiet: true });
        const manual = await t.full();
        await auto;
        expect(review(50).streak).toBeGreaterThan(5);
        expect(texts(manual)).not.toContain("Already");
    });

    it("reports nothing to change when Bunpro matches Anki", async () => {
        setup([{ gp: 51, due: DAY0 + 3, next: dayStart(DAY0 + 3) + H }]);
        const out = await t.full();
        expect(texts(out)).toContain("Nothing to change");
    });
});
