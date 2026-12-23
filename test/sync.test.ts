/** syncDue: Bunpro follows Anki one way, by four rules. */
import {
    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    type MockInstance,
    vi,
} from "vitest";

import {
    answeredElsewhere,
    selfStudyAnswer,
    atHydrate,
    D,
    DAY0,
    H,
    countsJson,
    dayStart,
    nextOf,
    queueJustRead,
    resetOnBunpro,
    resetWorld,
    review,
    setup,
    stub,
    world,
} from "./fakes/world";

import { checkLine } from "@/bridge/checkLine";

import { load, texts } from "./load";
import { viWaitFor } from "./waitFor";

let t: Awaited<ReturnType<typeof load>>;
const NOW = new Date(2026, 11, 13, 10, 0).getTime();

beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    // Only watched: it still schedules, and what it returned is cleared below.
    vi.spyOn(globalThis, "setTimeout");
    resetWorld();
    t = await load();
});
afterEach(() => {
    // Some timers outlast their test (refreshDueCounts sends again 5.5 s on):
    // fired during a later one, they would count in its world.
    // Node also clears a timer by its number, which types the spy's results.
    for (const { value } of vi.mocked(setTimeout).mock.results)
        clearTimeout(Number(value));
    vi.useRealTimers();
    vi.restoreAllMocks();
});

const answers = () => world().anki.filter((a) => a.startsWith("answer"));

describe("rule 1: due in Anki → due on Bunpro", () => {
    it("lowers an item Bunpro shows later by one stage, due now", async () => {
        setup([{ gp: 1, isDue: true, next: NOW + D }]);
        const out = await t.quick();
        expect(review(1).streak).toBe(4);
        expect(nextOf(1)).toBeLessThanOrEqual(Date.now());
        expect(texts(out)).toContain("Made 1 item due");
        expect(world().refreshes).toBe(1);
    });

    it("logs what Bunpro reported before and right after lowering", async () => {
        const info = vi.spyOn(console, "info").mockImplementation(() => {});
        setup([{ gp: 1, isDue: true, next: NOW + D }]);
        await t.quick();
        const next = new Date(NOW + D).toISOString();
        const lowered = new Date(nextOf(1)).toISOString();
        expect(info).toHaveBeenCalledWith(
            `[bunpro-fsrs] made due: gp1 (review ${review(1).id}) stage 5 → 4, next_review ${next} → ${lowered}, now ${new Date(NOW).toISOString()}`,
        );
    });

    it("still makes the item due when the re-read after lowering fails", async () => {
        const info = vi.spyOn(console, "info").mockImplementation(() => {});
        setup([{ gp: 1, isDue: true, next: NOW + D }]);
        atHydrate(2, () => {
            world().hydrateReply = "nonsense";
        });
        const out = await t.quick();
        expect(review(1).streak).toBe(4);
        expect(texts(out)).toContain("Made 1 item due");
        expect(info).toHaveBeenCalledWith(
            expect.stringContaining(
                `stage 5 → ?, next_review ${new Date(NOW + D).toISOString()} → ? (after: couldn't read (`,
            ),
        );
    });

    it("logs that the review is missing when the re-read doesn't find it", async () => {
        const info = vi.spyOn(console, "info").mockImplementation(() => {});
        setup([{ gp: 1, isDue: true, next: NOW + D }]);
        atHydrate(2, () => {
            world().reviews.clear();
        });
        const out = await t.quick();
        expect(texts(out)).toContain("Made 1 item due");
        expect(info).toHaveBeenCalledWith(
            expect.stringContaining(
                "(after: couldn't read (not in the reviews))",
            ),
        );
    });

    it("syncs the other stubs when one is deleted in Anki meanwhile", async () => {
        setup([
            { gp: 1, isDue: true, next: NOW + D },
            { gp: 2, isDue: true, next: NOW + D },
        ]);
        const gone = world().stubs.keys().next().value;
        world().before.cardsInfo = () => {
            world().stubs.delete(gone ?? 0);
        };
        const out = await t.quick();
        expect(review(2).streak).toBe(4);
        expect(texts(out)).toContain("Made 1 item due");
        // Only what it changed: nothing about the deleted one.
        expect(world().notices.map((n) => n.text)).toEqual(
            out.map((r) => r.text),
        );
    });

    it("leaves an item due in both", async () => {
        setup([{ gp: 2, isDue: true, next: NOW - H }]);
        await t.quick();
        expect(world().bunpro).toEqual([]);
        expect(world().refreshes).toBe(0);
    });

    it("raises an item at stage 0 to 1, then lowers it to 0, due now", async () => {
        setup([{ gp: 3, streak: 0, isDue: true, next: NOW + H }]);
        const id = review(3).id;
        const out = await t.quick();
        expect(world().bunpro).toEqual([`set ${id} 1`, `set ${id} 0`]);
        expect(review(3).streak).toBe(0);
        expect(nextOf(3)).toBeLessThanOrEqual(Date.now());
        expect(texts(out)).toContain("Made 1 item due");
        expect(texts(out)).not.toContain("stage 0");
    });

    it("does the same for a stage 0 item Bunpro has no next date for", async () => {
        setup([{ gp: 59, streak: 0, isDue: true, next: null }]);
        const id = review(59).id;
        await t.quick();
        expect(world().bunpro).toEqual([`set ${id} 1`, `set ${id} 0`]);
    });

    it("leaves a stage 0 item already due on Bunpro", async () => {
        setup([{ gp: 60, streak: 0, isDue: true, next: NOW - H }]);
        await t.quick();
        expect(world().bunpro).toEqual([]);
    });

    it("lowers a stage 1 item with one write", async () => {
        setup([{ gp: 61, streak: 1, isDue: true, next: NOW + D }]);
        const id = review(61).id;
        await t.quick();
        expect(world().bunpro).toEqual([`set ${id} 0`]);
    });

    it("doesn't lower a stage 0 item whose raising failed", async () => {
        setup([{ gp: 62, streak: 0, isDue: true, next: NOW + H }]);
        world().failStage.add(1);
        const out = await t.quick();
        expect(world().bunpro).toEqual([]);
        expect(texts(out)).toMatch(/gp62 \(/);
        expect(texts(out)).not.toContain("Made");
    });

    it("lowers 1 → 0 at the next check when the lowering of a stage 0 item failed", async () => {
        setup([{ gp: 63, streak: 0, isDue: true, next: NOW + H }]);
        const id = review(63).id;
        world().failStage.add(0);
        const out = await t.quick();
        expect(world().bunpro).toEqual([`set ${id} 1`]);
        expect(review(63).streak).toBe(1);
        expect(texts(out)).toMatch(/gp63 \(/);
        world().failStage.clear();
        world().bunpro.length = 0;
        await t.quick();
        expect(world().bunpro).toEqual([`set ${id} 0`]);
        expect(review(63).streak).toBe(0);
    });

    it("lowers an item Bunpro has no next date for", async () => {
        setup([{ gp: 56, isDue: true, next: null }]);
        await t.quick();
        expect(review(56).streak).toBe(4);
    });

    it("lists several items made due, with no hint away from reviews", async () => {
        location.pathname = "/grammar_points/x";
        setup([
            { gp: 57, isDue: true, next: NOW + D },
            { gp: 58, isDue: true, next: NOW + D },
        ]);
        const out = await t.quick();
        location.pathname = "/dashboard";
        expect(texts(out)).toBe(
            "Made 2 items due on Bunpro, as in Anki (gp57, gp58).",
        );
    });

    it("goes by Anki's is:due only, not the calendar date", async () => {
        // After midnight, before the 4 AM rollover: the stub is due on Anki's next day.
        vi.setSystemTime(new Date(2026, 11, 13, 0, 25));
        setup([
            {
                gp: 4,
                streak: 7,
                due: DAY0 + 1,
                isDue: false,
                next: Date.now() + 3 * H,
            },
        ]);
        await t.full();
        expect(world().bunpro).toEqual([]);
    });

    it("leaves an item Bunpro releases this very moment", async () => {
        setup([{ gp: 15, isDue: true, next: NOW }]);
        await t.quick();
        expect(world().bunpro).toEqual([]);
    });

    it("doesn't wait for another item's answer", async () => {
        setup([
            {
                gp: 16,
                studied: 6,
                acc: 100,
                counts: "5/0",
                isDue: true,
                next: NOW - H,
            },
            { gp: 17, isDue: true, next: NOW + D },
        ]);
        await t.saveAnswer({ reviewId: 160, grade: 3, at: NOW });
        world().refuse.add(1600); // so it stays waiting
        await t.quick();
        expect(review(17).streak).toBe(4);
    });
});

describe("rule 2: not due in Anki → not due on Bunpro", () => {
    it("raises a stage that is too low, with one write", async () => {
        // 10 d: stage 7 (12 d) is the lowest of at least 10 d.
        setup([{ gp: 5, streak: 3, due: DAY0 + 3, next: NOW + D }]);
        const out = await t.full();
        expect(world().bunpro).toEqual(["set 50 7"]);
        expect(texts(out)).toContain("Moved 1 item");
    });

    it("moves an item to the other rule's stage at the next full check, and back", async () => {
        // 10 d: stage 7 (12 d) under Later, stage 6 (8 d) under Earlier.
        setup([{ gp: 19, streak: 7, due: DAY0 + 3, next: NOW + D }]);
        await t.full();
        expect(world().bunpro).toEqual([]);
        t.stageRule.save("earlier");
        const out = await t.full();
        expect(review(19).streak).toBe(6);
        expect(texts(out)).toContain("Moved 1 item");
        t.stageRule.save("later");
        await t.full();
        expect(review(19).streak).toBe(7);
    });

    it("lowers a stage that is too high, then raises it", async () => {
        setup([{ gp: 6, streak: 9, due: DAY0 + 1, next: NOW + 40 * D }]);
        await t.full();
        expect(world().bunpro).toEqual(["set 60 6", "set 60 7"]);
    });

    it("leaves the right stage alone while Bunpro isn't due", async () => {
        setup([{ gp: 13, streak: 7, due: DAY0 + 1, next: NOW + D }]);
        await t.full();
        expect(world().bunpro).toEqual([]);
    });

    it("lowers and raises the right stage when Bunpro has it due", async () => {
        // Bunpro's 3 AM can come before Anki's 4 AM; only a raise sets the date.
        setup([{ gp: 16, streak: 7, due: DAY0 + 1, next: NOW - H }]);
        await t.full();
        expect(world().bunpro).toEqual(["set 160 6", "set 160 7"]);
    });

    it("picks the stage with the SRS interval modifier at once", async () => {
        // Anki's interval is 3 d. At ×0.5, stage 5 is 2 d and stage 6 is 4 d.
        world().modifiers = { grammar: 0.5 };
        setup([
            { gp: 14, streak: 1, due: DAY0 + 3, goodIvl: 3, next: NOW - H },
        ]);
        await t.full();
        expect(world().bunpro).toEqual(["set 140 6"]);
        expect(nextOf(14)).toBeGreaterThanOrEqual(dayStart(DAY0 + 3));
    });

    it("parks no later than needed with a modifier above 1", async () => {
        // At ×2, stage 3 is 2 d and stage 4 (2 d) is 4 d: at least the 3 d.
        world().modifiers = { grammar: 2 };
        setup([
            { gp: 15, streak: 1, due: DAY0 + 3, goodIvl: 3, next: NOW - H },
        ]);
        await t.full();
        expect(world().bunpro).toEqual(["set 150 4"]);
        expect(nextOf(15)).toBeGreaterThanOrEqual(dayStart(DAY0 + 3));
    });

    it("parks at Master past 176 days, and at stage 11 up to it", async () => {
        setup([
            { gp: 7, due: DAY0 + 400, goodIvl: 400, next: NOW - H },
            // Past even Master's 730 d.
            { gp: 9, due: DAY0 + 800, goodIvl: 800, next: NOW - H },
            { gp: 17, due: DAY0 + 177, goodIvl: 177, next: NOW - H },
            { gp: 18, due: DAY0 + 176, goodIvl: 176, next: NOW - H },
        ]);
        await t.full();
        expect([7, 9, 17, 18].map((gp) => review(gp).streak)).toEqual([
            12, 12, 12, 11,
        ]);
    });

    it("leaves an item in a learning step alone, though it is due on Bunpro", async () => {
        const step = Math.floor(NOW / 1000) + 3600;
        setup([{ gp: 8, queue: 1, due: step, goodIvl: 30, next: NOW - H }]);
        await t.full();
        expect(world().bunpro).toEqual([]);
    });

    describe("mid-wrap-up on Bunpro", () => {
        // A live miss left the stub relearning with a step Anki doesn't
        // want yet, while the item is still due on Bunpro.
        const step = Math.floor(NOW / 1000) + 3600;
        const relearning = { queue: 1, due: step, next: NOW - H };

        it("leaves an item with misses Bunpro hasn't closed, then follows Anki once the wrap-up is passed", async () => {
            setup([{ gp: 9, ...relearning, misses: 1, updated: NOW }]);
            // The miss was heard live.
            world().reviewLog.push({ cardId: 900, id: NOW - 100, ease: 1 });
            await t.full();
            expect(world().bunpro).toEqual([]);
            expect(world().refreshes).toBe(0);
            // Once the wrap-up is passed, the step is still Anki's to time.
            review(9).misses = 0;
            await t.full();
            expect(world().bunpro).toEqual([]);
        });

        it("leaves an item due in Anki but not on Bunpro", async () => {
            setup([{ gp: 10, isDue: true, next: NOW + D, misses: 2 }]);
            await t.quick();
            expect(world().bunpro).toEqual([]);
            expect(review(10).streak).toBe(5);
        });
    });

    it("isn't applied by quick checks", async () => {
        setup([{ gp: 10, due: DAY0 + 3, next: NOW - H }]);
        await t.quick();
        expect(world().bunpro).toEqual([]);
    });

    it.each([
        ["suspended", -1],
        ["buried", -2],
        ["buried", -3],
    ])(
        "re-parks a %s stub whose item is due on Bunpro, and says so instead of giving a date",
        async (blocked, queue) => {
            // Overdue in Anki, which means nothing while it is blocked.
            setup([
                { gp: 70, queue, due: DAY0 - 5, goodIvl: 30, next: NOW - H },
            ]);
            const out = await t.full();
            // 30 d: stage 9 (48 d) is the lowest of at least 30 d.
            expect(review(70).streak).toBe(9);
            expect(texts(out)).toBe(
                `Moved 1 item on Bunpro to follow Anki (gp70 → stage 9, ${blocked} in Anki).`,
            );
        },
    );

    it("leaves a suspended stub alone in a quick check, which looks at stubs due or new in Anki", async () => {
        setup([{ gp: 71, queue: -1, due: DAY0 - 5, next: NOW - H }]);
        await t.quick();
        expect(world().bunpro).toEqual([]);
        expect(world().searches).toContainEqual(
            expect.stringContaining("(is:due OR is:new)"),
        );
    });

    it("is applied by automatic runs over an hour after the last full check", async () => {
        setup([{ gp: 19, due: DAY0 + 3, next: NOW - H }]);
        queueJustRead();
        world().gm.set("syncLastFull", NOW - H);
        await t.syncDue();
        expect(world().bunpro).toEqual([]);
        world().gm.set("syncLastFull", NOW - H - 1);
        await t.syncDue();
        expect(review(19).streak).toBe(7);
        expect(world().gm.get("syncLastFull")).toBe(NOW);
    });

    it("shows the stage and Anki's date even when Bunpro gives no next date", async () => {
        setup([{ gp: 59, due: DAY0 + 3, next: NOW - H }]);
        // The sync's read, then re-parking's.
        atHydrate(2, () => (review(59).next = null));
        const out = await t.full();
        const day = new Date(dayStart(DAY0 + 3)).toLocaleDateString(undefined, {
            dateStyle: "medium",
        });
        expect(texts(out)).toBe(
            `Moved 1 item on Bunpro to follow Anki (gp59 → stage 7, due in Anki ${day}).`,
        );
    });

    it("parks a review card at the stage of its interval when Anki wants it sooner", async () => {
        // 30 d: stage 9 (48 d), though Anki wants it tomorrow.
        setup([
            { gp: 61, streak: 1, due: DAY0 + 1, goodIvl: 30, next: NOW - H },
        ]);
        const out = await t.full();
        expect(world().bunpro).toEqual(["set 610 9"]);
        const day = new Date(dayStart(DAY0 + 1)).toLocaleString(undefined, {
            dateStyle: "medium",
            timeStyle: "short",
        });
        expect(texts(out)).toBe(
            `Moved 1 item on Bunpro to follow Anki (gp61 → stage 9, due in Anki ${day}).`,
        );
    });

    it("doesn't raise the stage for Bunpro's early release", async () => {
        // 2 d: stage 4 (2 d), though Bunpro's 3 AM comes before Anki's 4 AM.
        setup([
            { gp: 62, streak: 1, due: DAY0 + 2, goodIvl: 2, next: NOW - H },
        ]);
        await t.full();
        expect(world().bunpro).toEqual(["set 620 4"]);
    });

    it("parks at the interval's stage, not at the stage reaching Anki's day", async () => {
        // 3 d, wanted in 3 days: stage 5 (4 d) is the lowest of at least 3 d.
        setup([
            { gp: 63, streak: 1, due: DAY0 + 3, goodIvl: 3, next: NOW - H },
        ]);
        await t.full();
        expect(review(63).streak).toBe(5);
    });

    it("parks a review card at its interval's stage at once when Bunpro releases it before Anki wants it", async () => {
        setup([
            {
                gp: 65,
                streak: 1,
                due: DAY0 + 1,
                goodIvl: 30,
                next: NOW - H,
            },
        ]);
        await t.full();
        expect(review(65).streak).toBe(9);
        // Parked far out, it isn't moved again.
        world().bunpro.length = 0;
        await t.full();
        expect(world().bunpro).toEqual([]);
    });

    it("treats an unreadable last-full-check time as never", async () => {
        setup([{ gp: 64, due: DAY0 + 3, next: NOW - H }]);
        world().gm.set("syncLastFull", "an hour ago");
        await t.syncDue();
        expect(nextOf(64)).toBeGreaterThanOrEqual(dayStart(DAY0 + 3));
    });

    it("parks an item without a date when Anki's day can't be read", async () => {
        setup([{ gp: 54, due: DAY0 + 3, next: NOW - H }]);
        world().before["statistics.getToday"] = () => {
            throw new Error("busy");
        };
        const out = await t.full();
        expect(world().bunpro).toEqual(["set 540 7"]);
        expect(texts(out)).toBe(
            "Moved 1 item on Bunpro to follow Anki (gp54 → stage 7).",
        );
    });

    it("parks an item without a date when Anki's day number is unknown", async () => {
        setup([{ gp: 32, due: DAY0 + 3, next: NOW - H }]);
        world().dayUnknown = true;
        const out = await t.full();
        expect(world().bunpro).toEqual(["set 320 7"]);
        expect(texts(out)).toBe(
            "Moved 1 item on Bunpro to follow Anki (gp32 → stage 7).",
        );
    });

    it("sets a Master+ item that Bunpro brought back to Master again", async () => {
        setup([
            {
                gp: 80,
                streak: 12,
                recurringMastered: true,
                due: DAY0 + 300,
                goodIvl: 400,
                next: NOW - H,
            },
        ]);
        const id = review(80).id;
        // Stored by the version that could only report it.
        world().gm.set("syncWarned", [`${id}:masterplus`]);
        const out = await t.full();
        expect(world().bunpro).toEqual([`set ${id} 11`, `set ${id} 12`]);
        expect(texts(out)).toMatch(
            /^Moved 1 item on Bunpro to follow Anki \(gp80 → stage 12, due in Anki [^)]+\)\.$/,
        );
        expect(world().gm.get("syncWarned")).toEqual([]);
    });

    it("parks nothing when Bunpro can't give the interval modifiers", async () => {
        setup([{ gp: 55, streak: 3, due: DAY0 + 3, next: NOW + D }]);
        world().failPaths.set("/user", 500);
        vi.spyOn(console, "warn").mockImplementation(() => {});
        const out = await t.full();
        expect(world().bunpro).toEqual([]);
        expect(texts(out)).toContain("Couldn't sync");
    });

    describe("before Bunpro releases it", () => {
        it("does nothing in a full check, even a few minutes before", async () => {
            setup([
                { gp: 11, streak: 7, due: DAY0 + 1, next: NOW + 30 * 60e3 },
            ]);
            await t.full();
            expect(world().bunpro).toEqual([]);
        });

        it("does nothing a millisecond before release", async () => {
            setup([{ gp: 33, streak: 7, due: DAY0 + 1, next: NOW + 1 }]);
            await t.full();
            expect(world().bunpro).toEqual([]);
        });

        it("moves it once it is released", async () => {
            setup([{ gp: 12, due: DAY0 + 1, next: NOW }]);
            await t.full();
            expect(nextOf(12)).toBeGreaterThanOrEqual(dayStart(DAY0 + 1));
        });
    });
});

describe("rule 3: answers given elsewhere reach Anki", () => {
    const notices = () => world().notices.map((n) => n.text);
    /** An Again that put the stub into its relearning step, as told for an answer before the last. */
    const again = (name: string): unknown =>
        expect.stringMatching(
            new RegExp(`^${name}: Again → relearning, next step `),
        );

    it("says nothing of having nothing to change after recovering an answer", async () => {
        setup([
            {
                gp: 20,
                studied: 11,
                acc: 90,
                counts: "10/1",
                due: DAY0 + 3,
                next: NOW + 3 * D,
            },
            // In step, so there is a count to give.
            { gp: 2, due: DAY0 + 3, next: NOW + 3 * D, goodIvl: 4 },
        ]);
        const out = await t.full();
        expect(answers()).toEqual(["answer 2000 3"]);
        expect(texts(out)).not.toContain("Nothing to change");
        expect(texts(world().notices)).not.toContain("Nothing to change");
    });

    it("says nothing of having nothing to change after queuing misses in wrap-up", async () => {
        setup([
            { gp: 20, misses: 1, updated: NOW, due: DAY0 + 3, next: NOW - H },
        ]);
        const out = await t.full();
        expect(answers()).toEqual(["answer 2000 1"]);
        expect(out).toEqual([]);
    });

    it("counts the items in step when there is nothing to change", async () => {
        setup([
            { gp: 2, due: DAY0 + 3, next: NOW + 3 * D, goodIvl: 4 },
            { gp: 3, due: DAY0 + 3, next: NOW + 3 * D, goodIvl: 4 },
        ]);
        expect((await t.full()).map((r) => r.text)).toEqual([
            "Nothing to change: Bunpro matches Anki for all 2 bridged items.",
        ]);
    });

    it("says answers are on their way when every stub waits for one", async () => {
        setup([{ gp: 20, due: DAY0 + 3, next: NOW + 3 * D }]);
        world().refuse.add(2000);
        await t.saveAnswer({ reviewId: 200, grade: 3, at: NOW });
        expect((await t.full()).map((r) => r.text)).toEqual([
            "Nothing to change yet: answers are still on their way to Anki.",
        ]);
    });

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
        // The sent answers tell it (above); the sync reports nothing for them.
        expect(out).toEqual([]);
        expect(answers()).toEqual(["answer 2000 3"]);
        expect(JSON.parse(stub(20).counts ?? "")).toMatchObject({
            v: 1,
            times_studied: 11,
            misses: 1,
        });
        expect(await t.loadAnswers()).toEqual([]);
        expect(notices()).toEqual([
            "gp20: Recovered 1 review older than 24 hours (1 Correct); its time and number of repeated misses unknown. Sent 1 answer not yet in Anki (Good).",
            expect.stringContaining("gp20: Good → review"),
        ]);
        expect(world().notices.map((n) => n.kind)).toEqual(["ok", "ok"]);
    });

    it("brings in a miss as Again, then Good for its wrap-up, told and followed once", async () => {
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
        // Bunpro's exact counts with each.
        expect(world().anki.filter((a) => a.startsWith("counts"))).toEqual([
            "counts 2101 11/2",
            "counts 2101 11/2",
        ]);
        expect(notices()).toEqual([
            "gp21: Recovered 1 review older than 24 hours (1 Missed); its time and number of repeated misses unknown. Sent 2 answers not yet in Anki (Again, Good).",
            again("gp21"),
            expect.stringContaining("gp21: Good → review"),
        ]);
        // Re-parked once, after the Good.
        expect(world().bunpro).toEqual(["set 210 7"]);
    });

    it("tells and follows each item once when several are found at the same moment", async () => {
        const found = { due: DAY0 + 3, next: NOW + 3 * D, counts: "10/1" };
        setup([
            { gp: 28, studied: 11, acc: 81, ...found },
            { gp: 29, studied: 11, acc: 90, ...found },
        ]);
        await t.full();
        // Timed just before the same moment, so the two items' answers meet.
        expect(answers()).toEqual([
            "answer 2800 1",
            "answer 2800 3",
            "answer 2900 3",
        ]);
        expect(notices()).toEqual([
            "gp28: Recovered 1 review older than 24 hours (1 Missed); its time and number of repeated misses unknown. Sent 2 answers not yet in Anki (Again, Good).",
            again("gp28"),
            expect.stringContaining("gp28: Good → review"),
            "gp29: Recovered 1 review older than 24 hours (1 Correct); its time and number of repeated misses unknown. Sent 1 answer not yet in Anki (Good).",
            expect.stringContaining("gp29: Good → review"),
        ]);
        expect(world().bunpro.filter((b) => b.startsWith("set 280"))).toEqual([
            "set 280 7",
        ]);
    });

    it("collapses several answers into one", async () => {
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
        await t.full();
        expect(answers()).toEqual(["answer 2200 3"]);
        const found = world().notices.find((n) => n.text.includes("2 reviews"));
        expect(found?.kind).toBe("ok");
        expect(found?.text).toBe(
            "gp22: Recovered 2 reviews older than 24 hours (2 Correct); their times, order and number of repeated misses unknown. Sent 1 answer not yet in Anki (Good).",
        );
    });

    describe("with Bunpro's history", () => {
        /** 10/1 on the stub; Bunpro now has `studied` answers and `misses` misses. */
        const elsewhere = (gp: number, studied: number, misses: number) =>
            setup([
                {
                    gp,
                    studied,
                    acc: Math.floor(100 * (1 - misses / studied)),
                    counts: "10/1",
                    due: DAY0 + 3,
                    next: NOW + 3 * D,
                },
            ]);

        it("queues every answer as given, oldest first, and tells them", async () => {
            elsewhere(20, 13, 2);
            answeredElsewhere(20, 3, true);
            answeredElsewhere(20, 2, false);
            answeredElsewhere(20, 1, true);
            await t.full();
            expect(answers()).toEqual([
                "answer 2000 3",
                "answer 2000 1",
                "answer 2000 3",
                "answer 2000 3",
            ]);
            // Bunpro's exact counts with each.
            expect(world().anki.filter((a) => a.startsWith("counts"))).toEqual(
                [0, 1, 2, 3].map(() => "counts 2001 13/2"),
            );
            expect(notices()).toEqual([
                // The newest is in both lists: told under the last session.
                "gp20: Recovered 1 review from the last session (Correct); its exact time and repeated misses unknown. Sent 1 answer not yet in Anki (Good).",
                "gp20: Recovered 2 reviews from the last 24 hours (Correct, Missed); their exact times and repeated misses unknown. Sent 3 answers not yet in Anki (Good; Again, Good).",
                expect.stringContaining("gp20: Good → review"),
                again("gp20"),
                expect.stringContaining("gp20: Good → review"),
                expect.stringContaining("gp20: Good → review"),
            ]);
            expect(world().notices.map((n) => n.kind)).toEqual(
                Array(6).fill("ok"),
            );
            expect(world().bunpro).toEqual(["set 200 7"]);
            // Both routes, once.
            expect(world().historyFetches).toBe(2);
        });

        it("counts the reviews instead of listing them past three", async () => {
            elsewhere(20, 15, 2);
            answeredElsewhere(20, 5, true);
            answeredElsewhere(20, 4, true);
            answeredElsewhere(20, 3, false);
            answeredElsewhere(20, 2, true);
            answeredElsewhere(20, 1, true);
            await t.full();
            expect(notices()[1]).toBe(
                "gp20: Recovered 4 reviews from the last 24 hours (3 Correct, 1 Missed); their exact times and repeated misses unknown. Sent 5 answers not yet in Anki (Good; Good; Again, Good; Good).",
            );
        });

        it("still lists three reviews one by one", async () => {
            elsewhere(20, 14, 2);
            answeredElsewhere(20, 4, true);
            answeredElsewhere(20, 3, false);
            answeredElsewhere(20, 2, true);
            answeredElsewhere(20, 1, true);
            await t.full();
            expect(notices()[1]).toBe(
                "gp20: Recovered 3 reviews from the last 24 hours (Correct, Missed, Correct); their exact times and repeated misses unknown. Sent 4 answers not yet in Anki (Good; Again, Good; Good).",
            );
        });

        it("times each answer by Bunpro's hour, the inferred one just before the oldest", async () => {
            elsewhere(20, 13, 2);
            answeredElsewhere(20, 5, false);
            answeredElsewhere(20, 2, true);
            world().refuse.add(2000);
            await t.full();
            const hour = Math.floor(NOW / H) * H;
            // The older answer, inferred, has no hour: it sorts just before
            // the oldest history answer. Only the last tells the count.
            const waiting = (await t.loadAnswers()).filter(
                (a) => a.reviewId === 200,
            );
            expect(waiting).toMatchObject([
                { at: hour - 5 * H - 1, grade: 3 },
                { at: hour - 5 * H + 1, grade: 1 },
                { at: hour - 5 * H + 2, grade: 3 },
                {
                    at: hour - 2 * H + 3,
                    grade: 3,
                    found: { answered: 3, fromHistory: 2 },
                },
            ]);
            for (const i of [0, 1, 2])
                expect(waiting[i]).not.toHaveProperty("found");
        });

        describe("with an answer given here as well", () => {
            /** The stub recorded one answer given here (11/1); Bunpro has 12/2. */
            const alsoHere = (gp: number) => {
                setup([
                    {
                        gp,
                        studied: 12,
                        acc: 83,
                        counts: "11/1",
                        due: DAY0 + 3,
                        next: NOW + 3 * D,
                    },
                ]);
                // The live Good, taken in the hour it was given.
                world().reviewLog.push({ cardId: gp * 100, id: NOW, ease: 3 });
                world().refuse.add(gp * 100);
            };
            const hour = Math.floor(NOW / H) * H;

            it("sends the miss given elsewhere, dated at its own hour", async () => {
                alsoHere(20);
                answeredElsewhere(20, 0, true);
                answeredElsewhere(20, 2, false);
                await t.full();
                expect(
                    (await t.loadAnswers()).map(({ at, grade }) => ({
                        at,
                        grade,
                    })),
                ).toEqual([
                    { at: hour - 2 * H, grade: 1 },
                    { at: hour - 2 * H + 1, grade: 3 },
                ]);
            });

            it("sends a pass given elsewhere, not the one given here again", async () => {
                alsoHere(20);
                answeredElsewhere(20, 0, true);
                answeredElsewhere(20, 2, true);
                await t.full();
                expect(
                    (await t.loadAnswers()).map(({ at, grade }) => ({
                        at,
                        grade,
                    })),
                ).toEqual([{ at: hour - 2 * H, grade: 3 }]);
            });
        });

        it("takes only the newest answers the stub lacks, of its own review", async () => {
            elsewhere(20, 11, 1);
            answeredElsewhere(20, 3, false);
            answeredElsewhere(20, 2, true);
            answeredElsewhere(21, 1, false);
            await t.full();
            expect(answers()).toEqual(["answer 2000 3"]);
            expect(notices()).toEqual([
                "gp20: Recovered 1 review from the last 24 hours (Correct); its exact time and repeated misses unknown. Sent 1 answer not yet in Anki (Good).",
                expect.stringContaining("gp20: Good → review"),
            ]);
        });

        it("infers the older answers the history doesn't reach, placed first", async () => {
            elsewhere(20, 13, 2);
            answeredElsewhere(20, 1, true);
            await t.full();
            expect(answers()).toEqual([
                "answer 2000 1",
                "answer 2000 3",
                "answer 2000 3",
            ]);
            expect(world().notices.map((n) => n.kind)).toEqual(
                Array(5).fill("ok"),
            );
            expect(notices()).toEqual([
                "gp20: Recovered 1 review from the last session (Correct); its exact time and repeated misses unknown. Sent 1 answer not yet in Anki (Good).",
                "gp20: Recovered 2 reviews older than 24 hours (1 Correct, 1 Missed); their times, order and number of repeated misses unknown. Sent 2 answers not yet in Anki (Again, Good).",
                again("gp20"),
                expect.stringContaining("gp20: Good → review"),
                expect.stringContaining("gp20: Good → review"),
            ]);
        });

        it("infers an older Good when the history has the misses the totals counted", async () => {
            elsewhere(20, 13, 2);
            answeredElsewhere(20, 1, false);
            await t.full();
            expect(answers()).toEqual([
                "answer 2000 3",
                "answer 2000 1",
                "answer 2000 3",
            ]);
        });

        it("trusts the history over totals that count fewer misses", async () => {
            elsewhere(20, 13, 1);
            answeredElsewhere(20, 1, false);
            await t.full();
            expect(answers()).toEqual([
                "answer 2000 3",
                "answer 2000 1",
                "answer 2000 3",
            ]);
        });

        it("trusts the history over totals that count a miss it doesn't have", async () => {
            elsewhere(20, 11, 2);
            answeredElsewhere(20, 1, true);
            await t.full();
            expect(answers()).toEqual(["answer 2000 3"]);
        });

        describe("with misses Anki already has for the open attempt", () => {
            /** The stub's log, oldest first: Anki took these eases. */
            const logged = (...eases: number[]) =>
                eases.forEach((ease, i) =>
                    world().reviewLog.push({
                        cardId: 2000,
                        id: NOW - 100 + i,
                        ease,
                    }),
                );

            it("drops the Again of the attempt a miss heard here left open", async () => {
                elsewhere(20, 11, 2);
                answeredElsewhere(20, 1, false);
                logged(3, 1);
                await t.full();
                expect(answers()).toEqual(["answer 2000 3"]);
                // Anki has the Again: only the Good is sent, the review is still Missed.
                expect(notices()).toEqual([
                    "gp20: Recovered 1 review older than 24 hours (1 Missed); its time and number of repeated misses unknown. Sent 1 answer not yet in Anki (Good).",
                    expect.stringContaining("gp20: Good → review"),
                ]);
            });

            it("drops only the oldest attempt's Again of several", async () => {
                elsewhere(20, 12, 3);
                answeredElsewhere(20, 3, false);
                answeredElsewhere(20, 1, false);
                logged(1);
                await t.full();
                expect(answers()).toEqual([
                    "answer 2000 3",
                    "answer 2000 1",
                    "answer 2000 3",
                ]);
                expect(notices()).toEqual([
                    "gp20: Recovered 1 review from the last session (Missed); its exact time and repeated misses unknown. Sent 2 answers not yet in Anki (Again, Good).",
                    "gp20: Recovered 1 review from the last 24 hours (Missed); its exact time and repeated misses unknown. Sent 1 answer not yet in Anki (Good).",
                    expect.stringContaining("gp20: Good → review"),
                    again("gp20"),
                    expect.stringContaining("gp20: Good → review"),
                ]);
            });

            it("drops the inferred Again too, when there is no history", async () => {
                elsewhere(20, 11, 2);
                logged(1);
                await t.full();
                expect(answers()).toEqual(["answer 2000 3"]);
            });

            it("keeps every Again when the log ends with a Good", async () => {
                elsewhere(20, 11, 2);
                answeredElsewhere(20, 1, false);
                logged(1, 3);
                await t.full();
                expect(answers()).toEqual(["answer 2000 1", "answer 2000 3"]);
            });

            it("keeps a Good that comes first", async () => {
                elsewhere(20, 11, 1);
                answeredElsewhere(20, 1, true);
                logged(1);
                await t.full();
                expect(answers()).toEqual(["answer 2000 3"]);
            });
        });

        describe("misses given elsewhere, still in wrap-up", () => {
            /** An item with 2 misses in wrap-up, just changed; the stub's log ends in `eases`. */
            const inWrapup = (...eases: number[]) => {
                setup([
                    {
                        gp: 20,
                        misses: 2,
                        updated: NOW,
                        due: DAY0 + 3,
                        next: NOW - H,
                    },
                ]);
                eases.forEach((ease, i) =>
                    world().reviewLog.push({
                        cardId: 2000,
                        id: NOW - 100 + i,
                        ease,
                    }),
                );
            };
            const wrapupNotices = () =>
                world().notices.filter((n) => n.text.includes("wrap-up"));

            it("sends an Again for each, tells once, and leaves the item", async () => {
                inWrapup(3);
                await t.full();
                expect(answers()).toEqual(["answer 2000 1", "answer 2000 1"]);
                expect(wrapupNotices()).toHaveLength(1);
                expect(world().bunpro).toEqual([]);
            });

            it("dates them a ms apart before the sync", async () => {
                inWrapup(3);
                world().refuse.add(2000);
                await t.full();
                expect(
                    (await t.loadAnswers()).map(({ at, grade }) => ({
                        at,
                        grade,
                    })),
                ).toEqual([
                    { at: NOW - 2, grade: 1 },
                    { at: NOW - 1, grade: 1 },
                ]);
            });

            describe("with the wrap-up switch off", () => {
                const ignored = (n: number) =>
                    n === 1
                        ? "gp20: Detected 1 miss still in wrap-up from a review started on another device; its exact time unknown. Ignored: turned off in Experiments."
                        : `gp20: Detected ${n} misses still in wrap-up from a review started on another device; their exact times unknown. Ignored: turned off in Experiments.`;
                const told = (out: { text: string }[]) =>
                    out
                        .map((r) => r.text)
                        .filter((t) => t.includes("Detected"));

                beforeEach(() =>
                    t.saveExperiments({
                        ...t.loadExperiments(),
                        wrapups: false,
                    }),
                );

                it("queues no Agains, leaves the item and tells the misses once", async () => {
                    inWrapup(3);
                    const out = await t.full();
                    expect(answers()).toEqual([]);
                    expect(await t.loadAnswers()).toEqual([]);
                    expect(world().bunpro).toEqual([]);
                    expect(told(out)).toEqual([ignored(2)]);
                    expect(told(await t.full())).toEqual([]);
                });

                it("tells only the misses beyond those told", async () => {
                    inWrapup(3);
                    await t.full();
                    review(20).misses = 3;
                    expect(told(await t.full())).toEqual([ignored(1)]);
                });

                it("tells a later wrap-up again", async () => {
                    inWrapup(3);
                    await t.full();
                    review(20).misses = 0;
                    expect(told(await t.full())).toEqual([]);
                    review(20).misses = 2;
                    expect(told(await t.full())).toEqual([ignored(2)]);
                });

                it("tells nothing for misses Anki heard live", async () => {
                    inWrapup(3, 1, 1);
                    expect(told(await t.full())).toEqual([]);
                });
            });

            it("sends nothing for misses Anki heard live", async () => {
                inWrapup(3, 1, 1);
                await t.full();
                expect(answers()).toEqual([]);
            });

            it("doesn't send them again at the next sync", async () => {
                inWrapup(3);
                await t.full();
                await t.full();
                expect(answers()).toEqual(["answer 2000 1", "answer 2000 1"]);
            });

            it("sends only the Good for a wrap-up passed elsewhere afterwards", async () => {
                inWrapup(3);
                await t.full();
                Object.assign(review(20), {
                    misses: 0,
                    studied: 11,
                    acc: 81,
                    updated: NOW,
                });
                answeredElsewhere(20, 1, false);
                world().anki.length = 0;
                await t.full();
                expect(answers()).toEqual(["answer 2000 3"]);
            });
        });

        describe("with Experiments switched off", () => {
            const off = (
                ...keys: (keyof ReturnType<typeof t.loadExperiments>)[]
            ) =>
                t.saveExperiments({
                    ...t.loadExperiments(),
                    ...Object.fromEntries(keys.map((key) => [key, false])),
                });
            /** The last 24 hours: Good 3 h ago, a miss 2 h ago, Good 1 h ago (the last session's). */
            const threeAnswers = () => {
                elsewhere(20, 13, 2);
                answeredElsewhere(20, 3, true);
                answeredElsewhere(20, 2, false);
                answeredElsewhere(20, 1, true);
            };

            it("tells the answers of the last 24 hours and of the last session apart, each with its grades", async () => {
                elsewhere(20, 13, 1);
                answeredElsewhere(20, 3, false);
                answeredElsewhere(20, 2, true);
                // A later session, older than 24 hours: only the last session has it.
                answeredElsewhere(20, 30, true, Number.MAX_SAFE_INTEGER);
                world().refuse.add(2000);
                await t.full();
                expect((await t.loadAnswers()).at(-1)?.found?.sources).toEqual({
                    last24h: {
                        sent: 2,
                        left: 0,
                        grades: [1, 3, 3],
                        reviews: [false, true],
                    },
                    lastSession: {
                        sent: 1,
                        left: 0,
                        grades: [3],
                        reviews: [true],
                    },
                    older: { sent: 0, left: 0, grades: [], missed: 0 },
                });
            });

            it("tells each source apart, with no warning when everything came from the history", async () => {
                elsewhere(20, 12, 1);
                answeredElsewhere(20, 1, true);
                answeredElsewhere(20, 30, false, Number.MAX_SAFE_INTEGER);
                await t.full();
                expect(world().notices.map((n) => n.kind)).toEqual(
                    Array(5).fill("ok"),
                );
                expect(notices()).toEqual([
                    "gp20: Recovered 1 review from the last session (Missed); its exact time and repeated misses unknown. Sent 2 answers not yet in Anki (Again, Good).",
                    "gp20: Recovered 1 review from the last 24 hours (Correct); its exact time and repeated misses unknown. Sent 1 answer not yet in Anki (Good).",
                    again("gp20"),
                    expect.stringContaining("gp20: Good"),
                    expect.stringContaining("gp20: Good"),
                ]);
            });

            it("counts an answer both lists have under the last session when the last 24 hours are off", async () => {
                threeAnswers();
                off("last24h");
                world().refuse.add(2000);
                await t.full();
                expect((await t.loadAnswers())[0]?.found?.sources).toEqual({
                    last24h: {
                        sent: 0,
                        left: 2,
                        grades: [3, 1, 3],
                        reviews: [true, false],
                    },
                    lastSession: {
                        sent: 1,
                        left: 0,
                        grades: [3],
                        reviews: [true],
                    },
                    older: { sent: 0, left: 0, grades: [], missed: 0 },
                });
            });

            it("counts no more missed older reviews than there are", async () => {
                // The accuracy says 6 misses, but only 2 reviews are older.
                elsewhere(20, 12, 6);
                world().refuse.add(2000);
                await t.full();
                expect(
                    (await t.loadAnswers()).at(-1)?.found?.sources?.older,
                ).toEqual({ sent: 2, left: 0, grades: [1, 3], missed: 2 });
            });

            it("counts the older answers left out under their own switch", async () => {
                elsewhere(20, 13, 2);
                answeredElsewhere(20, 1, true);
                off("older");
                world().refuse.add(2000);
                await t.full();
                expect((await t.loadAnswers())[0]?.found?.sources).toEqual({
                    last24h: { sent: 0, left: 0, grades: [], reviews: [] },
                    lastSession: {
                        sent: 1,
                        left: 0,
                        grades: [3],
                        reviews: [true],
                    },
                    older: { sent: 0, left: 2, grades: [1, 3], missed: 1 },
                });
                // Kept for tabs running the previous version.
                expect((await t.loadAnswers())[0]?.found?.skipped).toBe(2);
            });

            it("says what each switch that is off left out, and what it would have sent", async () => {
                elsewhere(20, 14, 2);
                answeredElsewhere(20, 3, true);
                answeredElsewhere(20, 2, false);
                answeredElsewhere(20, 1, true);
                off("last24h", "older");
                await t.full();
                expect(world().notices.map((n) => n.kind)).toEqual([
                    "ok",
                    "ok",
                    "ok",
                    "ok",
                ]);
                expect(notices()).toEqual([
                    "gp20: Recovered 1 review from the last session (Correct); its exact time and repeated misses unknown. Sent 1 answer not yet in Anki (Good).",
                    "gp20: Detected 2 reviews from the last 24 hours (Correct, Missed); their exact times and repeated misses unknown. Ignored: turned off in Experiments.",
                    "gp20: Detected 1 review older than 24 hours (1 Correct); its time and number of repeated misses unknown. Ignored: turned off in Experiments.",
                    expect.stringContaining("gp20: Good"),
                ]);
            });

            it("leaves out the answers only the last 24 hours list, without taking them for older ones", async () => {
                threeAnswers();
                off("last24h");
                await t.full();
                expect(answers()).toEqual(["answer 2000 3"]);
                expect(notices()).toEqual([
                    "gp20: Recovered 1 review from the last session (Correct); its exact time and repeated misses unknown. Sent 1 answer not yet in Anki (Good).",
                    "gp20: Detected 2 reviews from the last 24 hours (Correct, Missed); their exact times and repeated misses unknown. Ignored: turned off in Experiments.",
                    expect.stringContaining("gp20: Good"),
                ]);
            });

            it("leaves out the answers only the last session lists", async () => {
                elsewhere(20, 12, 1);
                answeredElsewhere(20, 1, true);
                // A later session, older than 24 hours: only the last session has it.
                answeredElsewhere(20, 30, true, Number.MAX_SAFE_INTEGER);
                off("lastSession");
                await t.full();
                expect(answers()).toEqual(["answer 2000 3"]);
                expect(notices()).toEqual([
                    "gp20: Detected 1 review from the last session (Correct); its exact time and repeated misses unknown. Ignored: turned off in Experiments.",
                    "gp20: Recovered 1 review from the last 24 hours (Correct); its exact time and repeated misses unknown. Sent 1 answer not yet in Anki (Good).",
                    expect.stringContaining("gp20: Good"),
                ]);
            });

            it("tells an answer of both lists under the last session when both are off", async () => {
                elsewhere(20, 11, 1);
                answeredElsewhere(20, 1, true);
                off("lastSession", "last24h");
                const out = await t.full();
                expect(answers()).toEqual([]);
                expect(out.map((r) => r.text)).toEqual([
                    "gp20: Detected 1 review from the last session (Correct); its exact time and repeated misses unknown. Ignored: turned off in Experiments.",
                ]);
            });

            it("tells an answer of both lists as recovered from the last 24 hours when only the last session is off", async () => {
                elsewhere(20, 11, 1);
                answeredElsewhere(20, 1, true);
                off("lastSession");
                await t.full();
                expect(answers()).toEqual(["answer 2000 3"]);
                expect(notices()).toEqual([
                    "gp20: Recovered 1 review from the last 24 hours (Correct); its exact time and repeated misses unknown. Sent 1 answer not yet in Anki (Good).",
                    expect.stringContaining("gp20: Good"),
                ]);
            });

            it("tells an answer of both lists under the last session when both are on", async () => {
                elsewhere(20, 11, 1);
                answeredElsewhere(20, 1, true);
                await t.full();
                expect(answers()).toEqual(["answer 2000 3"]);
                expect(notices()).toEqual([
                    "gp20: Recovered 1 review from the last session (Correct); its exact time and repeated misses unknown. Sent 1 answer not yet in Anki (Good).",
                    expect.stringContaining("gp20: Good"),
                ]);
            });

            it("tells an answer only the last 24 hours list as detected under them when they are off", async () => {
                elsewhere(20, 12, 1);
                answeredElsewhere(20, 2, true);
                // A later session within the 24 hours, so the last session lacks it.
                answeredElsewhere(20, 1, true, Number.MAX_SAFE_INTEGER);
                off("last24h");
                await t.full();
                expect(answers()).toEqual(["answer 2000 3"]);
                expect(notices()).toEqual([
                    "gp20: Recovered 1 review from the last session (Correct); its exact time and repeated misses unknown. Sent 1 answer not yet in Anki (Good).",
                    "gp20: Detected 1 review from the last 24 hours (Correct); its exact time and repeated misses unknown. Ignored: turned off in Experiments.",
                    expect.stringContaining("gp20: Good"),
                ]);
            });

            it.each(["lastSession", "last24h"] as const)(
                "sends an answer of both lists with only %s off",
                async (key) => {
                    elsewhere(20, 11, 1);
                    answeredElsewhere(20, 1, true);
                    off(key);
                    await t.full();
                    expect(answers()).toEqual(["answer 2000 3"]);
                    expect(world().notices.map((n) => n.kind)).toEqual([
                        "ok",
                        "ok",
                    ]);
                },
            );

            it("leaves out the older answers the history doesn't reach", async () => {
                elsewhere(20, 13, 2);
                answeredElsewhere(20, 1, true);
                off("older");
                await t.full();
                expect(answers()).toEqual(["answer 2000 3"]);
                expect(notices()).toEqual([
                    "gp20: Recovered 1 review from the last session (Correct); its exact time and repeated misses unknown. Sent 1 answer not yet in Anki (Good).",
                    "gp20: Detected 2 reviews older than 24 hours (1 Correct, 1 Missed); their times, order and number of repeated misses unknown. Ignored: turned off in Experiments.",
                    expect.stringContaining("gp20: Good"),
                ]);
            });

            it("notes no skipped count when everything is sent", async () => {
                elsewhere(20, 11, 1);
                answeredElsewhere(20, 1, true);
                world().refuse.add(2000);
                await t.full();
                expect((await t.loadAnswers())[0]?.found).toMatchObject({
                    answered: 1,
                    fromHistory: 1,
                });
                expect((await t.loadAnswers())[0]?.found).not.toHaveProperty(
                    "skipped",
                );
            });

            it("copes with an attempt left open when nothing is queued", async () => {
                elsewhere(20, 11, 1);
                answeredElsewhere(20, 1, true);
                world().reviewLog.push({
                    cardId: 2000,
                    id: NOW - 100,
                    ease: 1,
                });
                off("lastSession", "last24h");
                await t.full();
                expect(answers()).toEqual([]);
                expect(world().anki).toEqual(["counts 2001 11/1"]);
            });

            it("sends nothing and records the counts when all are off, telling each source as detected and ignored", async () => {
                // One older answer besides the three the history lists.
                elsewhere(20, 14, 2);
                answeredElsewhere(20, 3, true);
                answeredElsewhere(20, 2, false);
                answeredElsewhere(20, 1, true);
                off("lastSession", "last24h", "older");
                const out = await t.full();
                expect(answers()).toEqual([]);
                expect(await t.loadAnswers()).toEqual([]);
                expect(world().anki).toEqual(["counts 2001 14/2"]);
                expect(out.map((r) => r.kind)).toEqual(["ok", "ok", "ok"]);
                // No re-park: nothing was sent, so the item isn't followed.
                expect(out.map((r) => r.text)).toEqual([
                    "gp20: Detected 1 review from the last session (Correct); its exact time and repeated misses unknown. Ignored: turned off in Experiments.",
                    "gp20: Detected 2 reviews from the last 24 hours (Correct, Missed); their exact times and repeated misses unknown. Ignored: turned off in Experiments.",
                    "gp20: Detected 1 review older than 24 hours (1 Correct); its time and number of repeated misses unknown. Ignored: turned off in Experiments.",
                ]);
                // Found once: the counts match Bunpro's now.
                world().anki.length = 0;
                expect(texts(await t.full())).not.toContain("Detected");
                expect(world().anki).toEqual([]);
            });

            it("tells the answers left out when nothing was queued, with the older switch still on", async () => {
                // The history explains the one answer: no older answer to send.
                elsewhere(20, 11, 1);
                answeredElsewhere(20, 1, true);
                off("lastSession", "last24h");
                const out = await t.full();
                expect(answers()).toEqual([]);
                expect(await t.loadAnswers()).toEqual([]);
                expect(world().anki).toEqual(["counts 2001 11/1"]);
                expect(out.map((r) => r.text)).toEqual([
                    "gp20: Detected 1 review from the last session (Correct); its exact time and repeated misses unknown. Ignored: turned off in Experiments.",
                ]);
            });

            it("tells the last session apart from the last 24 hours when both are off", async () => {
                elsewhere(20, 12, 1);
                answeredElsewhere(20, 1, true);
                // A later session, older than 24 hours: only the last session has it.
                answeredElsewhere(20, 30, true, Number.MAX_SAFE_INTEGER);
                off("lastSession", "last24h");
                const out = await t.full();
                expect(answers()).toEqual([]);
                expect(out.map((r) => r.text)).toEqual([
                    "gp20: Detected 1 review from the last session (Correct); its exact time and repeated misses unknown. Ignored: turned off in Experiments.",
                    "gp20: Detected 1 review from the last 24 hours (Correct); its exact time and repeated misses unknown. Ignored: turned off in Experiments.",
                ]);
            });

            it("says the Missed count may not be accurate for older answers left out past 100", async () => {
                elsewhere(20, 101, 2);
                off("lastSession", "last24h", "older");
                const out = await t.full();
                expect(answers()).toEqual([]);
                expect(out.map((r) => r.text)).toEqual([
                    "gp20: Detected 91 reviews older than 24 hours (90 Correct, 1 Missed); their times, order and number of repeated misses unknown. You've reviewed this over 100 times, so the Missed count may not be accurate. Ignored: turned off in Experiments.",
                ]);
            });
        });

        describe("answers recovered from Bunpro's review statistics", () => {
            it("tells one older answer beside one from the history", async () => {
                elsewhere(20, 12, 1);
                answeredElsewhere(20, 1, true);
                await t.full();
                expect(answers()).toEqual(["answer 2000 3", "answer 2000 3"]);
                expect(world().notices.map((n) => n.kind)).toEqual(
                    Array(4).fill("ok"),
                );
                expect(notices()).toEqual([
                    "gp20: Recovered 1 review from the last session (Correct); its exact time and repeated misses unknown. Sent 1 answer not yet in Anki (Good).",
                    "gp20: Recovered 1 review older than 24 hours (1 Correct); its time and number of repeated misses unknown. Sent 1 answer not yet in Anki (Good).",
                    expect.stringContaining("gp20: Good"),
                    expect.stringContaining("gp20: Good"),
                ]);
            });

            it("tells a single answer known by the statistics alone", async () => {
                elsewhere(20, 11, 0);
                await t.full();
                expect(world().notices.map((n) => n.kind)).toEqual([
                    "ok",
                    "ok",
                ]);
                expect(notices()).toEqual([
                    "gp20: Recovered 1 review older than 24 hours (1 Correct); its time and number of repeated misses unknown. Sent 1 answer not yet in Anki (Good).",
                    expect.stringContaining("gp20: Good"),
                ]);
            });

            it("tells several older answers, with no history", async () => {
                elsewhere(20, 13, 2);
                await t.full();
                expect(world().notices.map((n) => n.kind)).toEqual(
                    Array(3).fill("ok"),
                );
                expect(notices()).toEqual([
                    "gp20: Recovered 3 reviews older than 24 hours (2 Correct, 1 Missed); their times, order and number of repeated misses unknown. Sent 2 answers not yet in Anki (Again, Good).",
                    again("gp20"),
                    expect.stringContaining("gp20: Good"),
                ]);
            });

            it("keeps an answer from the history ok, without the older wording", async () => {
                elsewhere(20, 11, 1);
                answeredElsewhere(20, 1, true);
                await t.full();
                expect(world().notices.map((n) => n.kind)).toEqual([
                    "ok",
                    "ok",
                ]);
                expect(notices()[0]).not.toContain("older");
            });

            it("warns when Bunpro can't be followed, even when everything came from the history", async () => {
                elsewhere(20, 11, 1);
                answeredElsewhere(20, 1, true);
                // The hook runs once: let the check of the item's date through.
                world().before["cards.get"] = () => {
                    world().before["cards.get"] = () => {
                        throw new Error("no such card");
                    };
                };
                await t.full();
                // Only the notice of the following is a warning.
                expect(world().notices.map((n) => n.kind)).toEqual([
                    "ok",
                    "error",
                ]);
                expect(notices()[0]).not.toContain("follow");
                expect(notices()[1]).toContain("couldn't follow it on Bunpro");
            });

            it("leaves out the misses when the answer lacks them", async () => {
                setup([{ gp: 20, due: DAY0 + 3, next: NOW + 3 * D }]);
                const part = { sent: 0, left: 0, grades: [] };
                await t.saveAnswer({
                    reviewId: 200,
                    grade: 3,
                    at: NOW,
                    found: {
                        answered: 1,
                        fromHistory: 0,
                        sources: {
                            last24h: part,
                            lastSession: part,
                            older: { sent: 1, left: 0, grades: [3] },
                        },
                    },
                });
                await t.settled();
                expect(world().notices.map((n) => n.kind)).toEqual([
                    "ok",
                    "ok",
                ]);
                expect(notices()).toEqual([
                    "gp20: Recovered 1 review older than 24 hours; its time and number of repeated misses unknown. Sent 1 answer not yet in Anki (Good).",
                    expect.stringContaining("gp20: Good"),
                ]);
            });

            it("derives a history review's correctness from the grades when the answer lacks it", async () => {
                setup([{ gp: 20, due: DAY0 + 3, next: NOW + 3 * D }]);
                const none = { sent: 0, left: 0, grades: [] };
                await t.saveAnswer({
                    reviewId: 200,
                    grade: 3,
                    at: NOW,
                    found: {
                        answered: 2,
                        fromHistory: 2,
                        sources: {
                            last24h: { sent: 2, left: 0, grades: [3, 1, 3] },
                            lastSession: none,
                            older: none,
                        },
                    },
                });
                await t.settled();
                expect(notices()[0]).toBe(
                    "gp20: Recovered 2 reviews from the last 24 hours (Correct, Missed); their exact times and repeated misses unknown. Sent 3 answers not yet in Anki (Good; Again, Good).",
                );
            });

            it("says the Missed count may not be accurate past 100 answers", async () => {
                elsewhere(20, 101, 2);
                await t.full();
                expect(notices()[0]).toBe(
                    "gp20: Recovered 91 reviews older than 24 hours (90 Correct, 1 Missed); their times, order and number of repeated misses unknown. You've reviewed this over 100 times, so the Missed count may not be accurate. Sent 2 answers not yet in Anki (Again, Good).",
                );
            });

            it("says so past 100 answers when none were Missed", async () => {
                elsewhere(20, 101, 1);
                await t.full();
                expect(notices()[0]).toBe(
                    "gp20: Recovered 91 reviews older than 24 hours (91 Correct); their times, order and number of repeated misses unknown. You've reviewed this over 100 times, so the Missed count may not be accurate. Sent 1 answer not yet in Anki (Good).",
                );
            });

            it("says it for answers left out too", async () => {
                elsewhere(20, 101, 2);
                answeredElsewhere(20, 1, true);
                t.saveExperiments({ ...t.loadExperiments(), older: false });
                await t.full();
                expect(notices().slice(0, 2)).toEqual([
                    expect.stringContaining("Recovered 1 review from"),
                    "gp20: Detected 90 reviews older than 24 hours (89 Correct, 1 Missed); their times, order and number of repeated misses unknown. You've reviewed this over 100 times, so the Missed count may not be accurate. Ignored: turned off in Experiments.",
                ]);
            });

            it("gives the count as is at 100 answers", async () => {
                elsewhere(20, 100, 2);
                await t.full();
                expect(notices()[0]).toBe(
                    "gp20: Recovered 90 reviews older than 24 hours (89 Correct, 1 Missed); their times, order and number of repeated misses unknown. Sent 2 answers not yet in Anki (Again, Good).",
                );
            });

            // 91 answers and notices: over the 5 s default when the test
            // workers compete for the CPU.
            it("tells nothing of older answers when all come from the history", async () => {
                elsewhere(20, 101, 0);
                for (let i = 0; i < 91; i++)
                    answeredElsewhere(20, 1 + (i % 20), true);
                await t.full();
                expect(notices().slice(0, 2)).toEqual([
                    expect.stringContaining(
                        "gp20: Recovered 5 reviews from the last session (5 Correct);",
                    ),
                    expect.stringContaining(
                        "gp20: Recovered 86 reviews from the last 24 hours (86 Correct);",
                    ),
                ]);
                // Then one notice for each of the 91 answers.
                expect(notices().slice(2)).toEqual(
                    Array(91).fill(expect.stringContaining("gp20: Good")),
                );
                // The older notice's caveat is not for the history's.
                expect(notices()[0]).not.toContain("over 100");
                expect(world().notices.map((n) => n.kind)).toEqual(
                    Array(93).fill("ok"),
                );
            }, 30_000);
        });

        it("reads the last session when the last 24 hours have nothing", async () => {
            elsewhere(20, 11, 2);
            answeredElsewhere(20, 30, true);
            await t.full();
            // The totals alone would have said a miss.
            expect(answers()).toEqual(["answer 2000 3"]);
            expect(world().historyFetches).toBe(2);
        });

        it("reads only review entries, not self-study answers with the same id", async () => {
            elsewhere(20, 12, 1);
            answeredElsewhere(20, 1, true);
            // One with the id of this review (200), one with no review's.
            selfStudyAnswer(200, 1, false);
            selfStudyAnswer(99999, 2, false);
            await t.full();
            expect(answers()).toEqual(["answer 2000 3", "answer 2000 3"]);
        });

        it("reads a last session older than the last 24 hours, whatever they have", async () => {
            elsewhere(20, 11, 2);
            selfStudyAnswer(5, 1, true);
            // A later session than the one of the self-study answer.
            answeredElsewhere(20, 30, true, Number.MAX_SAFE_INTEGER);
            await t.full();
            expect(answers()).toEqual(["answer 2000 3"]);
            expect(world().historyFetches).toBe(2);
        });

        it("goes by the totals for what the last session doesn't reach", async () => {
            elsewhere(20, 12, 2);
            answeredElsewhere(20, 30, true);
            await t.full();
            expect(answers()).toEqual([
                "answer 2000 1",
                "answer 2000 3",
                "answer 2000 3",
            ]);
        });

        it("asks once for all the stubs found, and not when there is nothing to find", async () => {
            setup([
                {
                    gp: 20,
                    studied: 11,
                    acc: 90,
                    counts: "10/1",
                    due: DAY0 + 3,
                    next: NOW + 3 * D,
                },
                {
                    gp: 21,
                    studied: 11,
                    acc: 90,
                    counts: "10/1",
                    due: DAY0 + 3,
                    next: NOW + 3 * D,
                },
                {
                    gp: 22,
                    studied: 10,
                    acc: 90,
                    due: DAY0 + 3,
                    next: NOW + 3 * D,
                },
            ]);
            answeredElsewhere(20, 1, true);
            answeredElsewhere(21, 1, true);
            await t.full();
            expect(answers()).toEqual(["answer 2000 3", "answer 2100 3"]);
            expect(world().historyFetches).toBe(2);
        });

        it("doesn't ask when no stub has answers elsewhere", async () => {
            setup([{ gp: 22, due: DAY0 + 3, next: NOW + 3 * D }]);
            await t.full();
            expect(world().historyFetches).toBe(0);
        });

        describe.each([
            [
                "fails",
                () => world().failPaths.set("/summary/last_24_hours", 500),
            ],
            ["isn't history", () => (world().historyReply = { oops: 1 })],
            [
                "has no session ids",
                () => (world().historyReply = { history_objects: [] }),
            ],
            [
                "has an entry without a type",
                () =>
                    (world().historyReply = {
                        review_sessions: { data: [] },
                        history_objects: [
                            {
                                id: 200,
                                status: true,
                                time: "2026-12-15 19:00:00 +0000",
                            },
                        ],
                    }),
            ],
            [
                "has a time it can't read",
                () =>
                    (world().historyReply = {
                        review_sessions: { data: [] },
                        history_objects: [
                            {
                                id: 200,
                                type: "review",
                                status: true,
                                time: "noon",
                            },
                        ],
                    }),
            ],
            [
                "has a time that isn't one",
                () =>
                    (world().historyReply = {
                        review_sessions: { data: [] },
                        history_objects: [
                            {
                                id: 200,
                                type: "review",
                                status: true,
                                time: "2026-13-45 99:00:00 +0000",
                            },
                        ],
                    }),
            ],
        ])("when the history %s", (_, spoil) => {
            it("goes by the totals, warns once and carries on", async () => {
                const warn = vi
                    .spyOn(console, "warn")
                    .mockImplementation(() => {});
                setup([
                    {
                        gp: 20,
                        studied: 12,
                        acc: 82,
                        counts: "10/1",
                        due: DAY0 + 3,
                        next: NOW + 3 * D,
                    },
                    {
                        gp: 21,
                        studied: 11,
                        acc: 90,
                        counts: "10/1",
                        due: DAY0 + 3,
                        next: NOW + 3 * D,
                    },
                ]);
                answeredElsewhere(20, 1, true);
                spoil();
                await t.full();
                expect(answers()).toEqual([
                    "answer 2000 1",
                    "answer 2000 3",
                    "answer 2100 3",
                ]);
                expect(notices()).toContainEqual(
                    expect.stringContaining(
                        "gp20: Recovered 2 reviews older than 24 hours (1 Correct, 1 Missed); their times, order and number of repeated misses unknown. Sent 2 answers not yet in Anki (Again, Good).",
                    ),
                );
                expect(warn).toHaveBeenCalledTimes(1);
            });
        });
    });

    describe("answers stored before the sources were kept", () => {
        /** The answers of gp20's review, as an earlier version stored them. */
        const stored = async (
            grades: (1 | 3)[],
            found: { answered: number; fromHistory: number; skipped?: number },
        ) => {
            setup([{ gp: 20, due: DAY0 + 3, next: NOW + 3 * D }]);
            for (const [i, grade] of grades.entries())
                await t.saveAnswer({
                    reviewId: 200,
                    grade,
                    at: NOW + i,
                    ...(i === grades.length - 1 ? { found } : {}),
                });
            await t.settled();
        };

        it("tells one answer by its totals, without a warning", async () => {
            await stored([3], { answered: 1, fromHistory: 0 });
            expect(world().notices.map((n) => n.kind)).toEqual(["ok", "ok"]);
            expect(notices()).toEqual([
                "gp20: an answer from another device sent to Anki (Good).",
                expect.stringContaining("gp20: Good → review"),
            ]);
        });

        it("warns for several collapsed into one, with no history", async () => {
            await stored([1, 3], { answered: 3, fromHistory: 0 });
            expect(world().notices.map((n) => n.kind)).toEqual([
                "warn",
                "ok",
                "ok",
            ]);
            expect(notices()).toEqual([
                "gp20: 3 answers from another device sent to Anki as one (a miss: Again, then Good for its wrap-up): their order is unknown.",
                again("gp20"),
                expect.stringContaining("gp20: Good → review"),
            ]);
        });

        it("warns for older answers collapsed beside history answers", async () => {
            await stored([3], { answered: 3, fromHistory: 1 });
            expect(world().notices.map((n) => n.kind)).toEqual(["warn", "ok"]);
            expect(notices()).toEqual([
                "gp20: 3 answers from another device sent to Anki (Good); the oldest 2 of them as one, their order is unknown.",
                expect.stringContaining("gp20: Good → review"),
            ]);
        });

        it("tells what wasn't sent", async () => {
            await stored([3], { answered: 3, fromHistory: 1, skipped: 1 });
            expect(world().notices.map((n) => n.kind)).toEqual(["ok", "ok"]);
            expect(notices()).toEqual([
                "gp20: 2 answers from another device sent to Anki (Good); 1 not sent (turned off in Experiments).",
                expect.stringContaining("gp20: Good → review"),
            ]);
        });
    });

    it("brings in an answer at once, though the review has just changed", async () => {
        setup([
            {
                gp: 23,
                studied: 6,
                acc: 100,
                counts: "5/0",
                updated: NOW - 1,
                due: DAY0 + 3,
                next: NOW + 3 * D,
            },
        ]);
        await t.full();
        expect(answers()).toEqual(["answer 2300 3"]);
    });

    it("keeps an answer Anki refuses waiting, and sends it next time", async () => {
        setup([
            {
                gp: 36,
                studied: 6,
                acc: 100,
                counts: "5/0",
                due: DAY0 + 3,
                next: NOW + 3 * D,
            },
        ]);
        world().refuse.add(3600);
        await t.full();
        expect(world().anki).toEqual([]);
        expect(notices()).toEqual([
            "gp36: Anki refused Good (card open in Anki's reviewer?). Will retry.",
        ]);
        expect(world().notices.map((n) => n.kind)).toEqual(["warn"]);
        expect(await t.loadAnswers()).toHaveLength(1);
        // The tab closes; the answer is still waiting for the next page load.
        t = await load();
        world().refuse.clear();
        await t.settled();
        expect(answers()).toEqual(["answer 3600 3"]);
        expect(await t.loadAnswers()).toEqual([]);
    });

    it("keeps the rest of a miss waiting when Anki fails after taking its Again, without queueing it again", async () => {
        setup([
            {
                gp: 38,
                studied: 11,
                acc: 81,
                counts: "10/1",
                due: DAY0 + 3,
                next: NOW + 3 * D,
            },
        ]);
        world().before.answerCards = () => {
            world().before.answerCards = () => {
                throw new Error("Anki closed");
            };
        };
        // Time passes after the Again is taken: the Good's send starts later
        // than the Again's row in Anki's review log.
        world().before.updateNoteFields = () => {
            vi.setSystemTime(NOW + 10);
        };
        await t.full();
        expect(answers()).toEqual(["answer 3800 1"]);
        // The Again that reached Anki is told as the run ends.
        expect(notices()).toEqual([
            "Answer not sent to Anki yet: AnkiConnect answerCards: Anki closed It will be retried.",
            again("gp38"),
        ]);
        expect((await t.loadAnswers()).map((a) => a.grade)).toEqual([3]);
        // The next check finds the Good waiting: it sends it, and queues nothing.
        await t.full();
        expect(answers()).toEqual(["answer 3800 1", "answer 3800 3"]);
        expect(await t.loadAnswers()).toEqual([]);
    });

    it("drops answers for a stub suspended meanwhile, as the browser does, and doesn't find them again", async () => {
        setup([
            {
                gp: 39,
                studied: 6,
                acc: 100,
                counts: "5/0",
                due: DAY0 + 3,
                next: NOW + 3 * D,
            },
        ]);
        // Suspended between Anki's search and its card details.
        world().before.cardsInfo = () => {
            stub(39).queue = -1;
        };
        await t.full();
        // Bunpro's counts are written, so they aren't answers any more.
        expect(world().anki).toEqual(["counts 3901 6/0"]);
        expect(notices()).toEqual([
            "gp39: the stub is suspended in Anki, so Good wasn't sent. Unsuspend or unbury it to keep it in step.",
        ]);
        expect(world().notices.map((n) => n.kind)).toEqual(["warn"]);
        expect(await t.loadAnswers()).toEqual([]);
        stub(39).queue = 2;
        await t.full();
        expect(answers()).toEqual([]);
    });

    it("keeps the rest of a miss waiting when Anki takes only its Again", async () => {
        setup([
            {
                gp: 37,
                studied: 11,
                acc: 81,
                counts: "10/1",
                due: DAY0 + 3,
                next: NOW + 3 * D,
            },
        ]);
        world().answersLeft = 1;
        await t.full();
        expect(answers()).toEqual(["answer 3700 1"]);
        // Told of the refusal and the Again Anki took; the run's source isn't,
        // for the run isn't over, and nothing follows on Bunpro.
        expect(notices()).toEqual([
            "gp37: Anki refused Good (card open in Anki's reviewer?). Will retry.",
            again("gp37"),
        ]);
        expect(world().bunpro).toEqual([]);
        expect((await t.loadAnswers()).map((a) => a.grade)).toEqual([3]);
        world().answersLeft = Infinity;
        await t.full();
        expect(answers()).toEqual(["answer 3700 1", "answer 3700 3"]);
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
        await t.storeAnswer({ reviewId: 240, grade: 3, at: NOW });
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
        // Stored while Bunpro is asked, long before the stub is checked.
        world().onHydrate = () =>
            void t.saveAnswer({ reviewId: 250, grade: 3, at: NOW });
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

    it("adopts lower Bunpro counts when it gives no time of a reset", async () => {
        setup([
            {
                gp: 31,
                studied: 5,
                acc: 100,
                counts: "6/1",
                due: DAY0 + 4,
                next: NOW + 3 * D,
            },
        ]);
        const out = await t.full();
        expect(answers()).toEqual([]);
        expect(world().anki).toEqual(["counts 3101 5/0"]);
        expect(texts(out)).not.toContain("reset on Bunpro");
    });

    it("finds nothing after answers given here, a miss included, with Bunpro's matching counts", async () => {
        setup([
            {
                gp: 32,
                studied: 5,
                acc: 100,
                counts: "5/0",
                isDue: true,
                next: NOW - H,
            },
        ]);
        // Again, Again, Good: Bunpro counts one answer, one miss, at the wrap-up.
        [false, false, true].forEach((correct, i) =>
            t.forwardAnswer({
                reviewId: 320,
                correct,
                at: NOW + i,
                token: "t",
            }),
        );
        await t.settled();
        Object.assign(review(32), { studied: 6, acc: 83 });
        world().anki.length = 0;
        const out = await t.full();
        expect(answers()).toEqual([]);
        expect(texts(out)).not.toContain("reset on Bunpro");
    });
});

describe("an item reset on Bunpro", () => {
    const STARTED = NOW - 3 * H;
    const SETTLED = NOW - 10 * 60e3;
    /** Stub at 10/2, then Bunpro resets the item and counts `studied` since. */
    const reset = (gp: number, studied: number, acc: number | null) => {
        setup([
            {
                gp,
                studied: 10,
                acc: 80,
                counts: "10/2",
                updated: SETTLED,
                due: DAY0 + 3,
                next: NOW + 3 * D,
            },
        ]);
        resetOnBunpro(gp, STARTED);
        Object.assign(review(gp), { studied, acc, next: NOW + 3 * D });
    };
    const reported = (out: { text: string }[]) =>
        texts(out).includes("reset on Bunpro. Anki keeps its schedule");

    it("sends an answer given since, and records the counts from the reset", async () => {
        reset(100, 1, 100);
        answeredElsewhere(100, 1, true);
        const out = await t.full();
        expect(answers()).toEqual(["answer 10000 3"]);
        expect(world().anki).toContain("counts 10001 1/0");
        expect(reported(out)).toBe(true);
    });

    it("leaves out answers given since with their Experiments switches off, and records the counts", async () => {
        t.saveExperiments({
            wrapups: true,
            lastSession: false,
            last24h: false,
            older: true,
        });
        reset(106, 1, 100);
        answeredElsewhere(106, 1, true);
        const out = await t.full();
        expect(answers()).toEqual([]);
        expect(world().anki).toEqual(["counts 10601 1/0"]);
        expect(reported(out)).toBe(true);
        expect(texts(out)).toContain(
            "Detected 1 review from the last session (Correct)",
        );
    });

    it("sends a miss since the reset as Again, then Good", async () => {
        reset(101, 1, 0);
        answeredElsewhere(101, 1, false);
        await t.full();
        expect(answers()).toEqual(["answer 10100 1", "answer 10100 3"]);
        expect(world().anki).toContain("counts 10101 1/1");
    });

    it("leaves an answer heard in a browser since the reset", async () => {
        reset(102, 1, 100);
        answeredElsewhere(102, 1, true);
        world().reviewLog.push({ cardId: 10200, id: STARTED + 1, ease: 3 });
        const out = await t.full();
        expect(answers()).toEqual([]);
        expect(world().anki).toEqual(["counts 10201 1/0"]);
        expect(reported(out)).toBe(true);
    });

    it("sends the answers given elsewhere, not the one heard in a browser", async () => {
        reset(103, 3, 100);
        for (const hoursAgo of [3, 2, 1])
            answeredElsewhere(103, hoursAgo, true);
        world().reviewLog.push({ cardId: 10300, id: STARTED + 1, ease: 3 });
        await t.full();
        expect(answers()).toEqual(["answer 10300 3", "answer 10300 3"]);
        expect(world().anki).toContain("counts 10301 3/0");
    });

    it("only records the counts when nothing was answered since", async () => {
        reset(104, 0, null);
        const out = await t.full();
        expect(answers()).toEqual([]);
        expect(world().anki).toEqual(["counts 10401 0/0"]);
        expect(reported(out)).toBe(true);
    });

    it("finds no answers when Anki's Goods since the reset cover Bunpro's count", async () => {
        reset(105, 2, 100);
        answeredElsewhere(105, 1, true);
        for (const id of [STARTED + 1, STARTED + 2])
            world().reviewLog.push({ cardId: 10500, id, ease: 3 });
        await t.full();
        expect(answers()).toEqual([]);
        expect(world().anki).toEqual(["counts 10501 2/0"]);
    });

    it("counts only the Goods since the reset, not older ones", async () => {
        reset(106, 1, 100);
        answeredElsewhere(106, 1, true);
        world().reviewLog.push({ cardId: 10600, id: STARTED - 1, ease: 3 });
        await t.full();
        expect(answers()).toEqual(["answer 10600 3"]);
    });

    it("is found at once, though the review has just changed", async () => {
        reset(107, 1, 100);
        review(107).updated = NOW - 1;
        answeredElsewhere(107, 1, true);
        const out = await t.full();
        expect(answers()).toEqual(["answer 10700 3"]);
        expect(reported(out)).toBe(true);
    });

    it("sends the new miss after a reset, though Anki had an open miss before it", async () => {
        reset(109, 1, 0);
        answeredElsewhere(109, 1, false);
        // A miss heard here before the reset, its wrap-up never passed.
        world().reviewLog.push({ cardId: 10900, id: STARTED - 1, ease: 1 });
        await t.full();
        expect(answers()).toEqual(["answer 10900 1", "answer 10900 3"]);
    });

    it("drops the Again of a miss heard here since the reset, as its wrap-up was passed elsewhere", async () => {
        reset(113, 1, 0);
        answeredElsewhere(113, 1, false);
        world().reviewLog.push({ cardId: 11300, id: STARTED + 1, ease: 1 });
        await t.full();
        expect(answers()).toEqual(["answer 11300 3"]);
        expect(world().anki).toContain("counts 11301 1/1");
    });

    it("works out a miss since the reset from the counts when the history lacks it", async () => {
        reset(110, 1, 0);
        await t.full();
        expect(answers()).toEqual(["answer 11000 1", "answer 11000 3"]);
    });

    it("leaves out a miss Anki heard since the reset when working it out from the counts", async () => {
        // Bunpro: 2 answers, 1 miss; Anki has the miss (Again, Good) already.
        reset(111, 2, 50);
        for (const [i, ease] of [1, 3].entries())
            world().reviewLog.push({
                cardId: 11100,
                id: STARTED + 1 + i,
                ease,
            });
        await t.full();
        expect(answers()).toEqual(["answer 11100 3"]);
    });

    it("shows the reset as a warning", async () => {
        reset(112, 0, null);
        world().gm.set("syncLastFull", 0);
        await t.syncDue();
        expect(world().notices.map((n) => n.kind)).toEqual(["warn"]);
        expect(world().notices[0]?.text).toContain("gp112: reset on Bunpro.");
    });

    it("reports each reset once, and again for the next one", async () => {
        reset(108, 1, 100);
        answeredElsewhere(108, 1, true);
        const auto = () => {
            world().gm.set("syncLastFull", 0);
            return t.syncDue();
        };
        expect(reported(await auto())).toBe(true);
        expect(reported(await auto())).toBe(false);
        resetOnBunpro(108, NOW - H);
        review(108).updated = SETTLED; // following Anki touched it
        expect(reported(await auto())).toBe(true);
        expect(reported(await auto())).toBe(false);
    });
});

describe("a stub ahead of Bunpro", () => {
    /** Stub at 38, Bunpro at 37; the stub made after Bunpro started the review. */
    const ahead = (gp: number, started: number) => {
        setup([
            {
                gp,
                studied: 37,
                acc: 100,
                counts: "38/0",
                started,
                streak: 7, // in step, so nothing else is to be done
                due: DAY0 + 3,
                next: NOW + 3 * D,
            },
        ]);
        stub(gp).note = NOW - 12 * D;
        t.saveExperiments({ ...t.loadExperiments(), older: true });
    };

    it("only has Bunpro's counts recorded, with nothing sent or told", async () => {
        ahead(120, NOW - 150 * D);
        world().gm.set("syncLastFull", 0);
        await t.syncDue();
        expect(world().anki).toEqual([`counts ${NOW - 12 * D} 37/0`]);
        expect(await t.loadAnswers()).toEqual([]);
        expect(world().notices).toEqual([]);
    });

    it("is a reset when Bunpro started the review after the stub was made", async () => {
        ahead(121, NOW - D);
        const out = await t.full();
        expect(texts(out)).toContain("gp121: reset on Bunpro.");
    });
});

describe("a change made on Bunpro's page", () => {
    /** Stub at 10/2, not due in Anki; Bunpro's item then reset, so due there. */
    const resetItem = (gp: number) => {
        setup([
            {
                gp,
                studied: 10,
                acc: 80,
                counts: "10/2",
                updated: NOW - 10 * 60e3,
                due: DAY0 + 3,
                next: NOW + 3 * D,
            },
        ]);
        resetOnBunpro(gp, NOW - 60e3);
        Object.assign(review(gp), { next: NOW });
    };
    /** The hourly full check ran just now. */
    const afterFull = () => {
        world().gm.set("syncLastFull", Date.now());
        queueJustRead();
    };

    it("checks a reset item against Anki at once, and no other stub", async () => {
        setup(
            [300, 301].map((gp) => ({
                gp,
                studied: 10,
                acc: 80,
                counts: "10/2",
                updated: NOW - 10 * 60e3,
                due: DAY0 + 3,
                next: NOW + 3 * D,
            })),
        );
        resetOnBunpro(300, NOW - 60e3);
        Object.assign(review(300), { next: NOW });
        review(301).next = NOW - H; // due on Bunpro too, but not asked about
        afterFull();
        await t.syncAfterAction([review(300).id]);
        expect(new Set(world().hydrated)).toEqual(new Set([300]));
        expect(world().notices.map((n) => n.kind)).toEqual(["warn", "ok"]);
        expect(world().notices[0]?.text).toContain("gp300: reset on Bunpro.");
        expect(world().anki).toContain("counts 30001 0/0");
        expect(review(301).streak).toBe(5);
    });

    it("re-parks a reset item in the same check", async () => {
        resetItem(305);
        afterFull();
        await t.syncAfterAction([review(305).id]);
        expect(world().notices.map((n) => n.kind)).toEqual(["warn", "ok"]);
        expect(world().anki).toContain("counts 30501 0/0");
        expect(world().bunpro).toEqual([expect.stringMatching(/^set 3050 /)]);
        expect(nextOf(305)).toBeGreaterThan(NOW);
    });

    it("re-parks an item whose stage was lowered, though not due in Anki", async () => {
        setup([{ gp: 310, due: DAY0 + 3, next: NOW + 3 * D }]);
        Object.assign(review(310), { streak: 2, next: NOW - 1000 });
        afterFull();
        await t.syncAfterAction([review(310).id]);
        expect(world().bunpro).toEqual([expect.stringMatching(/^set 3100 /)]);
        expect(review(310).streak).toBeGreaterThan(2);
        expect(nextOf(310)).toBeGreaterThan(NOW);
    });

    it("doesn't ask Bunpro about an id that isn't bridged", async () => {
        setup([{ gp: 320, due: DAY0 + 3, next: NOW - H }]);
        afterFull();
        await t.syncAfterAction([999]);
        expect(world().hydrated).toEqual([]);
        expect(world().bunpro).toEqual([]);
    });

    it("checks every stub when the action doesn't say which items", async () => {
        setup([
            { gp: 330, due: DAY0 + 3, next: NOW - H },
            { gp: 331, due: DAY0 + 3, next: NOW - H },
        ]);
        afterFull();
        await t.syncAfterAction(null);
        expect(new Set(world().hydrated)).toEqual(new Set([330, 331]));
        expect(world().bunpro).toHaveLength(2);
        expect(world().gm.get("syncLastFull")).toBe(NOW);
    });

    it("counts as a full check when it checks every stub", async () => {
        setup([{ gp: 335, due: DAY0 + 3, next: NOW + 3 * D }]);
        world().gm.set("syncLastFull", 0);
        await t.syncAfterAction(null);
        expect(world().gm.get("syncLastFull")).toBe(NOW);
    });

    it("leaves the time of the last full check alone", async () => {
        setup([{ gp: 340, due: DAY0 + 3, next: NOW - H }]);
        world().gm.set("syncLastFull", NOW - 30 * 60e3);
        await t.syncAfterAction([review(340).id]);
        expect(world().bunpro).toHaveLength(1);
        expect(world().gm.get("syncLastFull")).toBe(NOW - 30 * 60e3);
        setup([]);
        await t.syncAfterAction([1]);
        expect(world().gm.get("syncLastFull")).toBe(NOW - 30 * 60e3);
    });

    it("is checked after a sync that is running, not dropped", async () => {
        setup([
            { gp: 350, isDue: true, next: NOW - H },
            { gp: 351, due: DAY0 + 3, next: NOW - H },
        ]);
        afterFull();
        let action: Promise<unknown> | undefined;
        // While the quick check asks Bunpro, the user acts on the page.
        world().onHydrate = () => {
            action = t.syncAfterAction([review(351).id]);
        };
        await t.syncDue();
        expect(world().bunpro).toEqual([]); // the quick check leaves rule 2
        await action;
        expect(world().bunpro).toHaveLength(1);
        expect(review(351).streak).toBeGreaterThan(5);
    });

    it("keeps the problems already reported for the stubs it doesn't check", async () => {
        setup([
            { gp: 370, isDue: true, next: NOW + D },
            { gp: 371, due: DAY0 + 3, next: NOW + 3 * D },
        ]);
        world().reviews.delete(370);
        expect(texts(await t.quick())).toContain("gp370 (not found");
        await t.syncAfterAction([review(371).id]);
        expect(world().gm.get("syncWarned")).toEqual(["3700:removed"]);
        expect(texts(await t.quick())).not.toContain("gp370 (not found");
    });

    it("a request for every stub made while a sync runs is still carried out", async () => {
        setup([
            { gp: 352, isDue: true, next: NOW - H },
            { gp: 353, due: DAY0 + 3, next: NOW - H },
        ]);
        afterFull();
        let action: Promise<unknown> | undefined;
        world().onHydrate = () => {
            action = t.syncAfterAction(null);
        };
        await t.syncDue();
        expect(world().bunpro).toEqual([]); // the quick check leaves rule 2
        await action;
        expect(review(353).streak).toBeGreaterThan(5);
    });

    it("forgets the problem of a checked stub once it is gone, and keeps the others", async () => {
        setup([
            { gp: 372, isDue: true, next: NOW + D },
            { gp: 373, isDue: true, next: NOW + D },
        ]);
        const back = { ...review(373) };
        world().reviews.delete(372);
        world().reviews.delete(373);
        await t.quick();
        expect(world().gm.get("syncWarned")).toEqual([
            "3720:removed",
            "3730:removed",
        ]);
        world().reviews.set(373, back);
        await t.syncAfterAction([back.id]);
        expect(world().gm.get("syncWarned")).toEqual(["3720:removed"]);
        // Gone again: reported again.
        world().reviews.delete(373);
        expect(texts(await t.quick())).toContain("gp373 (not found");
    });

    it("drops a stage 0 problem stored by an earlier version once the item is checked", async () => {
        setup([{ gp: 374, streak: 0, isDue: true, next: NOW - H }]);
        world().gm.set("syncWarned", ["3740:stage0"]);
        await t.quick();
        expect(world().gm.get("syncWarned")).toEqual([]);
    });

    describe("looking at a reset item again", () => {
        const dueInAnki = (gp: number) => {
            resetItem(gp);
            world().stubs.forEach((stub) => (stub.isDue = true));
        };

        // A second pass that fails is only logged; none must be tried.
        let warn: ReturnType<typeof vi.spyOn>;
        beforeEach(() => {
            warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        });
        afterEach(() => expect(warn).not.toHaveBeenCalled());

        it("is done once for a reset item, not for others", async () => {
            resetItem(380);
            afterFull();
            await t.syncAfterAction([review(380).id]);
            const withReset = world().hydrated.length;
            setup([{ gp: 381, streak: 7, due: DAY0 + 3, next: NOW + 3 * D }]);
            world().hydrated.length = 0;
            await t.syncAfterAction([review(381).id]);
            // One look at Bunpro; with a reset: that, the look again and re-parking's.
            expect(world().hydrated).toEqual([381]);
            expect(withReset).toBe(3);
        });

        it("is told each time the same item is reset again", async () => {
            resetItem(384);
            await t.syncAfterAction([review(384).id]);
            resetItem(384);
            await t.syncAfterAction([review(384).id]);
            const resets = world().notices.filter((n) =>
                n.text.includes("reset on Bunpro"),
            );
            expect(resets).toHaveLength(2);
            expect(resets[0]).toEqual(resets[1]);
        });

        it("is not done in a full check", async () => {
            resetItem(382);
            expect(texts(await t.full())).toContain("reset on Bunpro");
            expect(world().hydrated).toEqual([382]);
        });

        it("is not done in a quick check", async () => {
            dueInAnki(383);
            expect(texts(await t.quick())).toContain("reset on Bunpro");
            expect(world().hydrated).toEqual([383]);
        });
    });

    it("waits for a waiting answer to be sent first", async () => {
        setup([{ gp: 360, due: DAY0 + 3, next: NOW + 3 * D }]);
        afterFull();
        t.forwardAnswer({
            reviewId: review(360).id,
            token: "a",
            correct: true,
            at: NOW,
        });
        await t.syncAfterAction([review(360).id]);
        expect(world().anki[0]).toBe("answer 36000 3");
    });
});

describe("problems", () => {
    it("reports an item no longer in the Bunpro reviews", async () => {
        setup([{ gp: 40, isDue: true, next: NOW + D }]);
        world().reviews.delete(40);
        const out = await t.full();
        expect(texts(out)).toContain(
            "gp40 (not found on Bunpro; unbridge it from its page)",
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
        expect(out.map((r) => r.kind)).toEqual(["ok", "error"]);
    });

    it("reports a failed step as an error, apart from the problems it leaves", async () => {
        const newer = '{"v":2,"times_studied":10}';
        setup([
            { gp: 42, isDue: true, next: NOW + D },
            { gp: 46, isDue: true, next: NOW + D, rawCounts: newer },
        ]);
        world().failSet.add(420);
        const out = await t.full();
        expect(out.map((r) => r.kind)).toEqual(["error", "warn"]);
        expect(out[0]?.text).toMatch(/^Not synced: gp42 \(/);
        expect(out[1]?.text).toMatch(/^Not synced: gp46 \(/);
    });

    it("stops with a clear warning when the note type has no BridgeState field", async () => {
        setup([{ gp: 44, isDue: true, next: NOW + D }]);
        stub(44).counts = undefined;
        const out = await t.full();
        expect(world().bunpro).toEqual([]);
        expect(texts(out)).toContain(
            "has no BridgeState field. If this deck was made before 1.0, see Upgrading in the README; otherwise add it in Anki (Tools → Manage Note Types → Fields), then sync again.",
        );
        // Automatic runs say so once.
        world().gm.set("syncLastFull", 0);
        expect(texts(await t.syncDue())).toBe("");
    });

    it("leaves a stub whose state a newer script wrote, and says so once", async () => {
        const state = '{"v":2,"times_studied":10}';
        setup([
            { gp: 46, isDue: true, next: NOW + D, rawCounts: state },
            { gp: 47, isDue: true, next: NOW + D },
        ]);
        const out = await t.full();
        // Nothing is written to it, and no rule runs; the other stub is synced.
        expect(review(46).streak).toBe(5);
        expect(stub(46).counts).toBe(state);
        expect(world().anki).toEqual([]);
        expect(review(47).streak).toBe(4);
        expect(texts(out)).toContain(
            "Not synced: gp46 (its bridge state was written by a newer version of this script: update the script)",
        );
        // Automatic runs say so once.
        world().gm.set("syncLastFull", 0);
        expect(texts(await t.syncDue())).toBe("");
    });

    it("takes Bunpro's counts as the baseline for a state without a version, answering nothing", async () => {
        // As written before 1.0; the answer counted since isn't brought into Anki.
        setup([
            {
                gp: 49,
                studied: 11,
                acc: 90,
                rawCounts: '{"times_studied":10,"misses":1}',
                next: NOW + D,
            },
        ]);
        await t.full();
        expect(answers()).toEqual([]);
        expect(JSON.parse(stub(49).counts ?? "")).toEqual({
            v: 1,
            times_studied: 11,
            misses: 1,
        });
    });

    it("reports a manual sync that can't reach Anki", async () => {
        setup([{ gp: 45, isDue: true, next: NOW + D }]);
        world().ankiDown = true;
        const out = await t.full();
        expect(texts(out)).toContain("Couldn't sync: Can't reach AnkiConnect");
        expect(out.map((r) => r.kind)).toEqual(["error"]);
    });

    it("reports a manual sync that can't read the waiting answers", async () => {
        setup([{ gp: 45, isDue: true, next: NOW + D }]);
        Object.defineProperty(globalThis, "indexedDB", { value: undefined });
        const out = await t.full();
        expect(texts(out)).toMatch(
            /^Couldn't sync: Can't store answers in this browser's storage \(IndexedDB\)/,
        );
        expect(world().anki).toEqual([]);
    });

    it("pauses for another Bunpro account", async () => {
        setup([{ gp: 46, isDue: true, next: NOW + D }]);
        world().userId = 2;
        const out = await t.full();
        expect(world().bunpro).toEqual([]);
        expect(texts(out)).toContain("signed in to Bunpro as user2");
    });

    it("pauses automatic runs for another Bunpro account, saying so once", async () => {
        setup([{ gp: 47, isDue: true, next: NOW + D }]);
        world().userId = 2;
        expect(texts(await t.quick())).toContain(
            "signed in to Bunpro as user2",
        );
        expect(texts(await t.quick())).toBe("");
        expect(world().bunpro).toEqual([]);
    });

    it("reports each problem once in automatic runs, every time in manual ones", async () => {
        setup([{ gp: 48, isDue: true, next: NOW + D }]);
        world().reviews.delete(48);
        expect(texts(await t.quick())).toContain("gp48 (not found on Bunpro");
        expect(texts(await t.quick())).toBe("");
        expect(texts(await t.full())).toContain("gp48 (not found on Bunpro");
    });

    it("reports an item whose review changes while it's re-parked", async () => {
        setup([{ gp: 49, due: DAY0 + 3, next: NOW - H }]);
        // The sync's own read first, then re-parking's.
        world().onHydrate = () => {
            world().onHydrate = () => (review(49).id = 999);
        };
        const out = await t.full();
        expect(world().bunpro).toEqual([]);
        expect(texts(out)).toContain(
            "gp49 (Bunpro has no review 490 for this item any more.)",
        );
    });
});

describe("runs", () => {
    it("a manual sync waits for a running one, then does its full check", async () => {
        setup([
            { gp: 50, due: DAY0 + 5, next: NOW - H },
            // Due in both, so the quick check asks Bunpro.
            { gp: 55, isDue: true, next: NOW - H },
        ]);
        world().gm.set("syncLastFull", Date.now());
        queueJustRead();
        // Started while the quick check is asking Bunpro.
        let manual: Promise<{ text: string }[]> | undefined;
        world().onHydrate = () => {
            manual = t.full();
        };
        await t.syncDue();
        expect(world().bunpro).toEqual([]); // the quick check leaves rule 2
        expect(texts((await manual) ?? [])).toContain("Moved 1 item");
        expect(review(50).streak).toBeGreaterThan(5);
    });

    it("an automatic sync skips while another runs", async () => {
        setup([{ gp: 52, isDue: true, next: NOW + D }]);
        let second: Promise<{ text: string }[]> | undefined;
        world().onHydrate = () => {
            second = t.syncDue();
        };
        await t.full();
        expect(await second).toEqual([]);
        expect(world().bunpro).toEqual(["set 520 4"]);
    });

    it("two manual syncs at once both finish", async () => {
        setup([
            { gp: 61, due: DAY0 + 5, next: NOW - H },
            { gp: 62, isDue: true, next: NOW - H },
        ]);
        world().gm.set("syncLastFull", Date.now());
        const manual: Promise<{ text: string }[]>[] = [];
        world().onHydrate = () => {
            manual.push(t.full(), t.full());
        };
        expect(t.syncRunning()).toBe(false);
        const quick = t.syncDue();
        await quick;
        await Promise.all(manual);
        expect(manual).toHaveLength(2);
        expect(review(61).streak).toBeGreaterThan(5);
        expect(t.syncRunning()).toBe(false);
        expect(t.lastSyncRun()).toBe(NOW);
    });

    it("says when nothing is bridged", async () => {
        setup([]);
        expect(texts(await t.full())).toBe("No bridged items to sync.");
        expect(world().gm.get("syncLastFull")).toBe(NOW);
    });

    it("keeps an automatic run's failure quiet", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        setup([{ gp: 63, isDue: true, next: NOW + D }]);
        world().gm.set("syncLastFull", Date.now());
        world().before.findCards = () => {
            throw new Error("busy");
        };
        expect(await t.syncDue()).toEqual([]);
        expect(warn).toHaveBeenCalled();
    });

    it("says to set up first when not linked, in manual syncs only", async () => {
        await t.clearLink();
        expect(texts(await t.full())).toBe(
            "Not linked to Anki yet: open Settings to set up.",
        );
        expect(await t.syncDue()).toEqual([]);
    });

    it("shows a sync report every time, even when it reads the same", async () => {
        await t.clearLink();
        await t.syncDue({ manual: true });
        await t.syncDue({ manual: true });
        expect(world().notices).toHaveLength(2);
    });

    it("runs on load, on a path change, every minute and when the tab is shown", async () => {
        setup([{ gp: 53, isDue: true, next: NOW + D }]);
        world().gm.set("syncLastFull", Date.now());
        const timers: { ms: number; run: () => void }[] = [];
        vi.spyOn(globalThis, "setInterval").mockImplementation(((
            run: () => void,
            ms: number,
        ) => {
            timers.push({ run, ms });
            return 0;
        }) as typeof setInterval);
        /** Bunpro shows it later again; the next run makes it due. */
        const madeDueBy = async (trigger: () => void) => {
            review(53).streak = 5;
            review(53).next = NOW + D;
            trigger();
            await viWaitFor(() => expect(review(53).streak).toBe(4));
            // Let the run finish: a run still going makes the next one skip.
            await t.settled();
        };
        const timer = (ms: number) => {
            const found = timers.find((x) => x.ms === ms);
            if (!found) throw new Error(`no ${ms} ms timer`);
            return found.run;
        };

        await madeDueBy(() => t.watchSyncDue());
        await madeDueBy(() => timer(60e3)());
        await madeDueBy(() => {
            location.pathname = "/reviews";
            timer(500)();
        });
        await madeDueBy(() =>
            document.dispatchEvent(new Event("visibilitychange")),
        );

        // Hidden: no run.
        review(53).streak = 5;
        Object.assign(document, { visibilityState: "hidden" });
        document.dispatchEvent(new Event("visibilitychange"));
        Object.assign(document, { visibilityState: "visible" });
        location.pathname = "/dashboard";
        await t.settled();
        expect(review(53).streak).toBe(5);
    });

    it("reports nothing to change when Bunpro matches Anki", async () => {
        setup([
            {
                gp: 51,
                streak: 7,
                due: DAY0 + 3,
                next: dayStart(DAY0 + 3) + H,
            },
        ]);
        const out = await t.full();
        expect(texts(out)).toContain("Nothing to change");
    });
});

describe("before a review session", () => {
    const session = () => t.syncDue({ beforeSession: true });

    it("moves an item due on Bunpro that Anki doesn't want", async () => {
        setup([{ gp: 80, due: DAY0 + 3, next: NOW - H }]);
        world().gm.set("syncLastFull", Date.now());
        await session();
        expect(world().bunpro).toEqual([expect.stringMatching(/^set 800 /)]);
        expect(nextOf(80)).toBeGreaterThan(NOW);
    });

    it("lowers an item due in Anki that isn't due on Bunpro", async () => {
        setup([{ gp: 81, isDue: true, next: NOW + D }]);
        world().gm.set("syncLastFull", Date.now());
        await session();
        expect(review(81).streak).toBe(4);
    });

    it("changes nothing when the two agree, and is no full check", async () => {
        setup([
            { gp: 82, isDue: true, next: NOW - H },
            { gp: 83, due: DAY0 + 3, next: NOW + 3 * D },
        ]);
        world().gm.set("syncLastFull", NOW - H / 2);
        await session();
        expect(world().bunpro).toEqual([]);
        expect(world().gm.get("syncLastFull")).toBe(NOW - H / 2);
    });

    it("waits for a running sync, then does its own quick check", async () => {
        setup([
            { gp: 84, isDue: true, next: NOW - H },
            { gp: 85, isDue: true, next: NOW + D },
        ]);
        stub(85).isDue = false;
        world().gm.set("syncLastFull", Date.now());
        queueJustRead();
        // Anki has 85 due only from now on: the running check doesn't know.
        let waiting: Promise<unknown> | undefined;
        world().onHydrate = () => {
            stub(85).isDue = true;
            waiting = session();
        };
        await t.syncDue();
        expect(review(85).streak).toBe(5);
        await waiting;
        expect(review(85).streak).toBe(4);
    });

    it("ends quietly when Anki can't be reached", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        setup([{ gp: 86, isDue: true, next: NOW + D }]);
        world().gm.set("syncLastFull", Date.now());
        world().before.findCards = () => {
            throw new Error("busy");
        };
        expect(await session()).toEqual([]);
        expect(world().bunpro).toEqual([]);
    });
});

describe("syncsSettled", () => {
    /** Due on Bunpro, not in Anki: a quick check moves it. */
    const dueOnBunpro = (gp: number) => {
        setup([{ gp, due: DAY0 + 3, next: NOW - H }]);
        world().gm.set("syncLastFull", Date.now());
    };

    it("resolves at once when no sync runs", async () => {
        await expect(t.syncsSettled()).resolves.toBeUndefined();
    });

    it("resolves only after a running sync has finished, its Bunpro writes included", async () => {
        dueOnBunpro(90);
        const sync = t.syncDue();
        let writes: string[] | null = null;
        const settled = t.syncsSettled().then(() => {
            writes = [...world().bunpro];
        });
        await sync;
        await settled;
        expect(writes).toEqual([expect.stringMatching(/^set 900 /)]);
    });

    it("counts a call from the moment it is made, before its first await", async () => {
        dueOnBunpro(91);
        const sync = t.syncDue();
        await t.syncsSettled();
        expect(world().bunpro).toEqual([expect.stringMatching(/^set 910 /)]);
        await sync;
    });

    it("waits for a sync that starts while it waits", async () => {
        dueOnBunpro(92);
        let later: Promise<unknown> = Promise.resolve();
        // Anki wants item 93 due from now on: only the later sync sees it.
        setup([
            { gp: 92, due: DAY0 + 3, next: NOW - H },
            { gp: 93, isDue: false, next: NOW + D },
        ]);
        world().gm.set("syncLastFull", Date.now());
        world().onHydrate = () => {
            world().onHydrate = null;
            stub(93).isDue = true;
            later = t.syncDue({ full: true });
        };
        const first = t.syncDue();
        await t.syncsSettled();
        expect(review(93).streak).toBe(4);
        await Promise.all([first, later]);
    });

    it("resolves when the sync failed", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        dueOnBunpro(94);
        world().before.findCards = () => {
            throw new Error("busy");
        };
        const sync = t.syncDue();
        await expect(t.syncsSettled()).resolves.toBeUndefined();
        await sync;
    });
});

describe("rule 4: new in Anki → removed from Bunpro's reviews", () => {
    const forgotten = { queue: 0, due: 1, streak: 6, next: NOW + 9 * D };

    it.each(["quick", "full"] as const)(
        "a %s check removes a forgotten stub's item once, and zeroes the counts",
        async (kind) => {
            setup([{ gp: 70, ...forgotten, counts: "10/2" }]);
            const out = await t[kind]();
            expect(texts(out)).toBe(
                "gp70 is new in Anki, so it was removed from your Bunpro reviews. It comes back as a Bunpro lesson.",
            );
            expect(world().bunpro).toEqual(["remove 700"]);
            expect(review(70)).toMatchObject({ streak: 0, removed: true });
            expect(JSON.parse(stub(70).counts ?? "")).toEqual({
                v: 1,
                times_studied: 0,
                misses: 0,
            });
            // At least: a refresh timer left by an earlier test in this file
            // (real timers, 5.5 s) may add one while this one runs.
            expect(world().refreshes).toBeGreaterThan(0);
            // Removed and new in Anki: nothing more to do or to say.
            world().bunpro.length = 0;
            expect(texts(await t[kind]())).toBe(
                kind === "full"
                    ? "Nothing to change: Bunpro matches Anki for the bridged item."
                    : "",
            );
            expect(world().bunpro).toEqual([]);
            expect(stub(70).queue).toBe(0);
        },
    );

    it("removes the item of a stub whose state field is empty", async () => {
        setup([{ gp: 76, ...forgotten, counts: null }]);
        await t.quick();
        expect(review(76).removed).toBe(true);
        expect(JSON.parse(stub(76).counts ?? "")).toEqual({
            v: 1,
            times_studied: 0,
            misses: 0,
        });
    });

    it("sums several into one notice", async () => {
        setup([
            { gp: 71, ...forgotten },
            { gp: 72, ...forgotten },
        ]);
        const out = await t.quick();
        expect(out).toHaveLength(1);
        expect(texts(out)).toBe(
            "2 items new in Anki, so removed from your Bunpro reviews (gp71, gp72). They come back as Bunpro lessons.",
        );
    });

    it("removes an item that is at stage 0 with no answers too", async () => {
        setup([
            {
                gp: 73,
                queue: 0,
                due: 1,
                streak: 0,
                studied: 0,
                next: NOW - H,
                counts: "3/1",
            },
        ]);
        await t.quick();
        expect(world().bunpro).toEqual(["remove 730"]);
    });

    it("doesn't touch Bunpro for a stub that was never scheduled", async () => {
        setup([{ gp: 75, ...forgotten, unscheduled: true }]);
        const out = await t.quick();
        expect(world().bunpro).toEqual([]);
        expect(review(75).streak).toBe(6);
        expect(texts(out)).toBe(
            "Not synced: gp75 (its stub was never scheduled in Anki; unbridge it and bridge it again)",
        );
    });

    it("leaves a stub whose answers are waiting, which will make its card not new", async () => {
        setup([{ gp: 74, ...forgotten }]);
        await t.saveAnswer({ reviewId: 740, grade: 3, at: NOW });
        world().refuse.add(7400); // so it stays waiting
        await t.quick();
        expect(world().bunpro).toEqual([]);
        expect(review(74).removed).toBeUndefined();
    });

    it("reports an item whose removal Bunpro refuses, and goes on", async () => {
        setup([
            { gp: 77, ...forgotten },
            { gp: 78, ...forgotten },
        ]);
        world().failSet.add(770);
        const out = await t.quick();
        expect(review(78).removed).toBe(true);
        expect(texts(out)).toContain("gp77 (");
        expect(stub(77).counts).toContain('"times_studied":10');
    });
});

describe("rule 1: removed from Bunpro's reviews → added back", () => {
    // Removed on Bunpro: stage 0, no next review.
    const removed = { removed: true, streak: 0, next: null, studied: 0 };
    // A review card with a 10 d interval due in 3 days: stage 7 under Later.
    const later = { due: DAY0 + 3, counts: "10/1" };

    it("adds it back and parks it in one full check, with one notice", async () => {
        setup([{ gp: 80, ...removed, ...later }]);
        const out = await t.full();
        expect(world().bunpro).toEqual(["add 800", "set 800 7"]);
        expect(review(80)).toMatchObject({ streak: 7, removed: false });
        expect(nextOf(80)).toBeGreaterThan(Date.now());
        expect(texts(out)).toMatch(
            /^gp80 was removed from your Bunpro reviews; it's back \(stage 7, due in Anki [^)]+\), because Anki still schedules it\. To stop studying an item, unbridge it\.$/,
        );
        expect(texts(out)).not.toContain("Moved");
        expect(world().refreshes).toBeGreaterThan(0);
        // In step now.
        world().bunpro.length = 0;
        expect(texts(await t.full())).toBe(
            "Nothing to change: Bunpro matches Anki for the bridged item.",
        );
        expect(world().bunpro).toEqual([]);
    });

    it("parks at the stage of the Earlier setting", async () => {
        t.stageRule.save("earlier");
        setup([{ gp: 81, ...removed, ...later }]);
        await t.full();
        expect(review(81).streak).toBe(6);
    });

    it("leaves an item at stage 0, due now, when it is due in Anki", async () => {
        setup([{ gp: 82, ...removed, ...later, isDue: true }]);
        const out = await t.quick();
        expect(world().bunpro).toEqual(["add 820"]);
        expect(review(82).streak).toBe(0);
        expect(nextOf(82)).toBeLessThanOrEqual(Date.now());
        expect(texts(out)).toBe(
            "gp82 was removed from your Bunpro reviews; it's back (stage 0, due now), because Anki still schedules it. To stop studying an item, unbridge it.",
        );
        // Due in both: nothing more.
        world().bunpro.length = 0;
        expect(texts(await t.quick())).toBe("");
        expect(world().bunpro).toEqual([]);
    });

    it.each([1, 3])(
        "leaves an item at stage 0 while Anki is (re)learning it (type %i)",
        async (cardType) => {
            setup([{ gp: 83, ...removed, ...later, cardType, queue: 1 }]);
            await t.full();
            expect(world().bunpro).toEqual(["add 830"]);
            expect(review(83).streak).toBe(0);
        },
    );

    it("parks a suspended review card, and says so", async () => {
        setup([{ gp: 84, ...removed, ...later, queue: -1 }]);
        const out = await t.full();
        expect(world().bunpro).toEqual(["add 840", "set 840 7"]);
        expect(texts(out)).toContain("(stage 7, suspended in Anki)");
    });

    it("lists several, each where it is", async () => {
        setup([
            { gp: 85, ...removed, ...later },
            { gp: 86, ...removed, ...later, isDue: true },
        ]);
        const out = await t.full();
        expect(texts(out)).toMatch(
            /^2 items removed from your Bunpro reviews are back, because Anki still schedules them \(gp85: stage 7, due in Anki [^;]+; gp86: stage 0, due now\)\. To stop studying an item, unbridge it\.$/,
        );
    });

    it("does nothing for a removed item that is new in Anki", async () => {
        setup([{ gp: 87, ...removed, queue: 0, due: 1, counts: "0/0" }]);
        const out = await t.full();
        expect(world().bunpro).toEqual([]);
        expect(texts(out)).toBe(
            "Nothing to change: Bunpro matches Anki for the bridged item.",
        );
    });

    it("reports an item with no record at all, and writes nothing", async () => {
        setup([{ gp: 88, ...later, next: NOW + D }]);
        world().reviews.delete(88);
        const out = await t.full();
        expect(world().bunpro).toEqual([]);
        expect(texts(out)).toBe(
            "Not synced: gp88 (not found on Bunpro; unbridge it from its page)",
        );
    });

    it("adds a removed item back at once when its page's Remove is followed", async () => {
        setup([{ gp: 89, ...removed, ...later }]);
        await t.syncAfterAction([review(89).id]);
        expect(world().bunpro).toEqual(["add 890", "set 890 7"]);
    });

    it("isn't found by a quick check unless due or new in Anki", async () => {
        setup([{ gp: 79, ...removed, ...later }]);
        await t.quick();
        expect(world().bunpro).toEqual([]);
    });

    it("records Bunpro's counts, so counts that dropped aren't taken for a reset", async () => {
        // The stub knows 10/1; Bunpro shows 0 answers once the item is added back.
        setup([{ gp: 90, ...removed, ...later, studied: 0 }]);
        await t.full();
        expect(JSON.parse(stub(90).counts ?? "")).toMatchObject({
            times_studied: 0,
            misses: 0,
        });
        world().bunpro.length = 0;
        // The add set started_studying_at, so a drop would read as a reset.
        const out = await t.full();
        expect(texts(out)).toBe(
            "Nothing to change: Bunpro matches Anki for the bridged item.",
        );
        expect(world().bunpro).toEqual([]);
    });

    it("reports an item Bunpro doesn't show after adding it", async () => {
        setup([{ gp: 91, ...removed, ...later }]);
        atHydrate(2, () => {
            world().reviews.clear();
        });
        const out = await t.full();
        expect(texts(out)).toContain(
            "gp91 (Bunpro doesn't show the item in its reviews after adding it.)",
        );
    });
});

describe("long notices", () => {
    const gps = (n: number) => Array.from({ length: n }, (_, i) => 90 + i);
    const consoleNotes = () => {
        const info = vi.spyOn(console, "info").mockImplementation(() => {});
        // The notice itself is logged by the UI, and made-due diagnostics are
        // separate: keep only the full lists.
        return () =>
            info.mock.calls
                .map((c) => String(c[0]))
                .filter(
                    (line) =>
                        !line.includes("all in the console") &&
                        !line.includes("made due:"),
                );
    };

    it("shortens the made-due list to three and logs the full one", async () => {
        location.pathname = "/grammar_points/x";
        setup(gps(5).map((gp) => ({ gp, isDue: true, next: NOW + D })));
        const logged = consoleNotes();
        const out = await t.quick();
        location.pathname = "/dashboard";
        expect(texts(out)).toBe(
            "Made 5 items due on Bunpro, as in Anki (gp90, gp91, gp92 and 2 more; all in the console).",
        );
        expect(logged()).toEqual([
            "[bunpro-fsrs] Made 5 items due on Bunpro, as in Anki (gp90, gp91, gp92, gp93, gp94).",
        ]);
    });

    it("keeps the hint after a shortened made-due list", async () => {
        location.pathname = "/reviews";
        setup(gps(4).map((gp) => ({ gp, isDue: true, next: NOW + D })));
        const out = await t.quick();
        location.pathname = "/dashboard";
        expect(texts(out)).toBe(
            "Made 4 items due on Bunpro, as in Anki (gp90, gp91, gp92 and 1 more; all in the console). Reload to include them in this session.",
        );
    });

    it("shortens the moved list and logs the full one", async () => {
        setup(gps(4).map((gp) => ({ gp, due: DAY0 + 3, next: NOW - H })));
        const logged = consoleNotes();
        const out = await t.full();
        expect(texts(out)).toMatch(
            /^Moved 4 items on Bunpro to follow Anki \(gp90 → [^;]+; gp91 → [^;]+; gp92 → [^;]+ and 1 more; all in the console\)\.$/,
        );
        const [line, ...rest] = logged();
        expect(rest).toEqual([]);
        expect(line).toMatch(
            /^\[bunpro-fsrs\] Moved 4 items .*; gp93 → [^;]+\)\.$/,
        );
    });

    it("shortens the removed list and logs the full one", async () => {
        const forgotten = { queue: 0, due: 1, streak: 6, next: NOW + 9 * D };
        setup(gps(4).map((gp) => ({ gp, ...forgotten })));
        const logged = consoleNotes();
        const out = await t.quick();
        expect(texts(out)).toBe(
            "4 items new in Anki, so removed from your Bunpro reviews (gp90, gp91, gp92 and 1 more; all in the console). They come back as Bunpro lessons.",
        );
        expect(logged()).toEqual([
            "[bunpro-fsrs] 4 items new in Anki, so removed from your Bunpro reviews (gp90, gp91, gp92, gp93). They come back as Bunpro lessons.",
        ]);
    });

    it("shortens the problems and logs the full list", async () => {
        setup(gps(4).map((gp) => ({ gp, due: DAY0 + 3, next: NOW - H })));
        gps(4).forEach((gp) => world().reviews.delete(gp));
        const logged = consoleNotes();
        const out = await t.full();
        const problem = "(not found on Bunpro; unbridge it from its page)";
        expect(texts(out)).toBe(
            `Not synced: gp90 ${problem}; gp91 ${problem}; gp92 ${problem} and 1 more; all in the console`,
        );
        expect(logged()).toEqual([
            `[bunpro-fsrs] Not synced: ${gps(4)
                .map((gp) => `gp${gp} ${problem}`)
                .join("; ")}`,
        ]);
    });

    it("logs nothing extra for three entries", async () => {
        setup(gps(3).map((gp) => ({ gp, due: DAY0 + 3, next: NOW - H })));
        gps(3).forEach((gp) => world().reviews.delete(gp));
        const info = vi.spyOn(console, "info").mockImplementation(() => {});
        const out = await t.full();
        expect(texts(out)).toContain("gp92");
        expect(texts(out)).not.toMatch(/ and \d+ more/);
        expect(info).not.toHaveBeenCalled();
    });
});

describe("the debug line of each check", () => {
    const debug = vi.fn<typeof console.debug>();
    let listening: MockInstance<typeof document.addEventListener>;
    beforeEach(() => {
        debug.mockReset();
        vi.spyOn(console, "debug").mockImplementation(debug);
        listening = vi.spyOn(document, "addEventListener");
    });
    afterEach(async () => {
        // Before the timers are cleared: a check cut off from its replies
        // would keep the forwarding lock, and every later test would hang.
        await t.syncsSettled();
        for (const [type, listener] of listening.mock.calls)
            document.removeEventListener(type, listener);
        location.pathname = "/dashboard";
    });

    const lines = () =>
        debug.mock.calls
            .map(([text]) => String(text))
            .filter((text) => text.startsWith("[bunpro-fsrs] check "));
    /** An item due in both, and the hourly full check just run. */
    const inStep = (gp: number) => {
        setup([{ gp, isDue: true, next: NOW - H }]);
        world().gm.set("syncLastFull", Date.now());
    };

    it("names what started an automatic run: load, timer, path, visible", async () => {
        inStep(600);
        const timers: { ms: number; run: () => void }[] = [];
        vi.spyOn(globalThis, "setInterval").mockImplementation(((
            run: () => void,
            ms: number,
        ) => {
            timers.push({ run, ms });
            return 0;
        }) as typeof setInterval);
        const timer = (ms: number) => timers.find((x) => x.ms === ms)?.run();
        const logged = async (trigger: () => void, line: string) => {
            debug.mockClear();
            trigger();
            // Not vi.waitFor: with Date faked, each of its polls moves the
            // clock on, and a slow check would read "queue read 1 s ago".
            await t.syncsSettled();
            expect(lines()).toContain(line);
        };
        const found = "1 due in Anki, 1 looked at";
        const kept = "queue kept (read 0 s ago), 0 due on Bunpro not in Anki";

        await logged(
            () => t.watchSyncDue(),
            `[bunpro-fsrs] check load quick: ${found}; queue read, 0 due on Bunpro not in Anki`,
        );
        expect(lines()).toHaveLength(1);
        await logged(
            () => timer(60e3),
            `[bunpro-fsrs] check timer quick: ${found}; ${kept}`,
        );
        expect(lines()).toHaveLength(1);
        await logged(() => {
            location.pathname = "/reviews";
            timer(500);
        }, `[bunpro-fsrs] check path quick: ${found}; ${kept}`);
        await logged(
            () => document.dispatchEvent(new Event("visibilitychange")),
            `[bunpro-fsrs] check visible quick: ${found}; ${kept}`,
        );
    });

    it("says a check was skipped, besides the running check's own line", async () => {
        inStep(601);
        let second: Promise<unknown> | undefined;
        world().onHydrate = () => {
            second ??= t.syncDue();
        };
        await t.full();
        await second;
        expect(lines()).toEqual([
            "[bunpro-fsrs] check auto: skipped, a check is running",
            "[bunpro-fsrs] check manual full: 1 due in Anki, 1 looked at",
        ]);
    });

    it("gives a failed check's error, which is still warned about", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        inStep(602);
        world().before.findCards = () => {
            throw new Error("busy");
        };
        await t.syncDue({ beforeSession: true });
        expect(lines()).toEqual([
            expect.stringMatching(
                /^\[bunpro-fsrs\] check session quick: failed: .*busy/,
            ),
        ]);
        expect(warn).toHaveBeenCalledWith(
            "[bunpro-fsrs] sync skipped:",
            expect.any(Error),
        );
    });

    it("says when not linked", async () => {
        await t.clearLink();
        await t.syncDue();
        expect(lines()).toEqual(["[bunpro-fsrs] check auto: not linked"]);
    });

    it("says when paused for an account mismatch, manual or not", async () => {
        inStep(603);
        world().userId = 2;
        await t.syncDue();
        await t.full();
        expect(lines()).toEqual([
            "[bunpro-fsrs] check auto: paused, account mismatch",
            "[bunpro-fsrs] check manual: paused, account mismatch",
        ]);
    });

    it("counts the items only Bunpro has due, with one line for them too", async () => {
        setup([{ gp: 604, due: DAY0 + 3, next: NOW - H }]);
        world().gm.set("syncLastFull", Date.now());
        await t.syncDue();
        expect(world().bunpro).toEqual([expect.stringMatching(/^set 6040 /)]);
        expect(lines()).toEqual([
            "[bunpro-fsrs] check auto quick: 0 due in Anki, 0 looked at; queue read, 1 due on Bunpro not in Anki",
        ]);
    });

    it("names the hourly full check", async () => {
        setup([{ gp: 605, isDue: true, next: NOW - H }]);
        world().gm.set("syncLastFull", NOW - 2 * H);
        await t.syncDue();
        expect(lines()).toEqual([
            "[bunpro-fsrs] check auto full: 1 due in Anki, 1 looked at",
        ]);
    });

    it("names a check after a change on Bunpro's page", async () => {
        inStep(606);
        await t.syncAfterAction([review(606).id]);
        await t.syncAfterAction(null);
        expect(lines()).toEqual([
            "[bunpro-fsrs] check action only 1: 1 due in Anki, 1 looked at",
            "[bunpro-fsrs] check full full: 1 due in Anki, 1 looked at",
        ]);
    });
});

describe("checkLine", () => {
    const line = (facts: Omit<Parameters<typeof checkLine>[0], "trigger">) =>
        checkLine({ trigger: "timer", ...facts });

    it("gives what ended a check early, over what it had seen", () => {
        expect(line({ ended: "not linked" })).toBe(
            "[bunpro-fsrs] check timer: not linked",
        );
        expect(
            line({
                kind: "quick",
                ended: "failed: boom",
                looked: { due: 1, cards: 2 },
            }),
        ).toBe("[bunpro-fsrs] check timer quick: failed: boom");
    });

    it("gives what a check looked at, and the queue if it watched it", () => {
        const looked = { due: 3, cards: 41 };
        expect(line({ kind: "full", looked })).toBe(
            "[bunpro-fsrs] check timer full: 3 due in Anki, 41 looked at",
        );
        expect(
            line({
                kind: "quick",
                looked,
                queue: { source: "read (unchanged)", idle: 2 },
            }),
        ).toBe(
            "[bunpro-fsrs] check timer quick: 3 due in Anki, 41 looked at; queue read (unchanged), 2 due on Bunpro not in Anki",
        );
    });

    it("says a check failed when it left nothing else", () => {
        expect(line({})).toBe("[bunpro-fsrs] check timer: failed");
    });
});

describe("an item Bunpro schedules with its own FSRS", () => {
    const text =
        "(Bunpro schedules it with FSRS now; unbridge it from its page)";

    it.each([
        ["due in Anki, not on Bunpro", { isDue: true, next: NOW + D }],
        ["due on Bunpro, not in Anki", { due: DAY0 + 3, next: NOW - H }],
        ["new in Anki", { queue: 0, next: NOW + D }],
        ["removed from reviews", { removed: true, next: null }],
    ])("is only reported when %s", async (_, spec) => {
        setup([{ gp: 500, fsrs: true, ...spec }]);
        expect(texts(await t.full())).toBe(`Not synced: gp500 ${text}`);
        expect(world().bunpro).toEqual([]);
        expect(world().anki).toEqual([]);
    });

    it("queues nothing for answers given elsewhere", async () => {
        setup([
            { gp: 501, fsrs: true, studied: 12, counts: "10/1", next: NOW },
        ]);
        answeredElsewhere(501, 2, true);
        expect(texts(await t.full())).toBe(`Not synced: gp501 ${text}`);
        expect(await t.loadAnswers()).toEqual([]);
        expect(world().anki).toEqual([]);
    });

    it("syncs again once the flag is gone, and reports a later switch", async () => {
        setup([{ gp: 502, fsrs: true, isDue: true, next: NOW + D }]);
        expect(texts(await t.quick())).toContain(`gp502 ${text}`);
        expect(texts(await t.quick())).not.toContain("gp502");
        review(502).fsrs = false;
        expect(texts(await t.quick())).toContain("Made 1 item due");
        expect(world().gm.get("syncWarned")).toEqual([]);
        review(502).fsrs = true;
        expect(texts(await t.quick())).toContain(`gp502 ${text}`);
    });

    it("isn't moved if it switched between the check and the move", async () => {
        setup([{ gp: 503, due: DAY0 + 3, next: NOW - H }]);
        atHydrate(2, () => {
            review(503).fsrs = true;
        });
        expect(texts(await t.full())).toContain(
            "gp503 (Bunpro schedules it with its own FSRS.)",
        );
        expect(world().bunpro).toEqual([]);
    });
});

describe("a problem of a stub a quick check doesn't look at", () => {
    /** Not found on Bunpro: one not due in Anki, beside one that is. */
    const items = () => {
        setup([
            { gp: 510, due: DAY0 + 3, next: NOW + 3 * D },
            { gp: 511, isDue: true, next: NOW - H },
        ]);
    };

    it("stays told across quick checks", async () => {
        items();
        world().reviews.delete(510);
        expect(texts(await t.syncDue({ full: true }))).toContain(
            "gp510 (not found",
        );
        await t.quick();
        expect(world().gm.get("syncWarned")).toEqual(["5100:removed"]);
        expect(texts(await t.syncDue({ full: true }))).not.toContain("gp510");
    });

    it("is dropped by the next check that looks at it, and told again", async () => {
        items();
        const back = { ...review(511) };
        world().reviews.delete(511);
        expect(texts(await t.quick())).toContain("gp511 (not found");
        expect(texts(await t.quick())).not.toContain("gp511");
        world().reviews.set(511, back);
        await t.quick();
        expect(world().gm.get("syncWarned")).toEqual([]);
        world().reviews.delete(511);
        expect(texts(await t.quick())).toContain("gp511 (not found");
    });

    it("is dropped by a check of everything once its stub is gone", async () => {
        items();
        world().gm.set("syncWarned", ["9990:removed"]);
        await t.syncDue({ full: true });
        expect(world().gm.get("syncWarned")).toEqual([]);
    });
});
