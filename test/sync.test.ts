/** syncDue: Bunpro follows Anki one way, by the rules of docs/invariants.md. */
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
import { when } from "@/util";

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
/** A move's "next review A → B". */
const nexts = (before: number | null, after: number | null) => {
    const date = (ms: number | null) => (ms === null ? "none" : when(ms));
    const then = date(after);
    return `next review ${date(before)} → ${then}`;
};

describe("rule 4: due in Anki → due on Bunpro", () => {
    it("leaves an item Bunpro shows later at its interval's stage, due now", async () => {
        setup([{ gp: 1, isDue: true, next: NOW + D }]);
        const out = await t.quick();
        expect(review(1).streak).toBe(7);
        expect(nextOf(1)).toBeLessThanOrEqual(Date.now());
        expect(texts(out)).toBe(
            `gp1: stage 5 → 7, ${nexts(NOW + D, nextOf(1))}. Reason: due in Anki.`,
        );
        expect(world().refreshes).toBe(1);
    });

    it("keeps what Bunpro reported before and right after lowering with the entry", async () => {
        setup([{ gp: 1, isDue: true, next: NOW + D }]);
        await t.quick();
        expect(world().notices[0]?.stats?.[0]).toMatchObject({
            item: { type: "GrammarPoint", id: 1 },
            reviewId: review(1).id,
            review: {
                before: {
                    streak: 5,
                    nextReview: new Date(NOW + D).toISOString(),
                },
                after: {
                    streak: 7,
                    nextReview: new Date(nextOf(1)).toISOString(),
                },
            },
        });
        // The reply held the review: nothing was read after the change.
        expect(world().hydrated).toEqual([1]);
    });

    it.each([
        ["another shape", { oops: 1 }],
        ["no review", { data: [] }],
        ["nothing", null],
    ])("reads the item once when the reply holds %s", async (_, reply) => {
        setup([{ gp: 1, isDue: true, next: NOW + D }]);
        world().changeReply = reply ?? "";
        const out = await t.quick();
        expect(world().hydrated).toEqual([1, 1]);
        expect(texts(out)).toBe(
            `gp1: stage 5 → 7, ${nexts(NOW + D, nextOf(1))}. Reason: due in Anki.`,
        );
        expect(world().notices[0]?.stats?.[0]?.review.after?.streak).toBe(7);
    });

    it.each([
        ["fails", () => (world().hydrateReply = "nonsense")],
        ["doesn't find it", () => world().reviews.clear()],
    ])(
        "still makes the item due when that read %s, without saying its state",
        async (_, break_) => {
            vi.spyOn(console, "warn").mockImplementation(() => {});
            setup([{ gp: 1, isDue: true, next: NOW + D }]);
            world().changeReply = { oops: 1 };
            const id = review(1).id;
            atHydrate(2, break_);
            const out = await t.quick();
            expect(world().bunpro).toEqual([`set ${id} 8`, `set ${id} 7`]);
            expect(texts(out)).toBe(
                `gp1: stage 5 → ?, next review ${when(NOW + D)} → ?. Reason: due in Anki.`,
            );
            expect(world().notices[0]?.stats?.[0]).toMatchObject({
                reviewId: id,
                review: { after: null },
            });
        },
    );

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
        expect(review(2).streak).toBe(7);
        expect(texts(out)).toContain("Reason: due in Anki.");
        // Only what it changed: nothing about the deleted one.
        expect(world().notices.map((n) => n.text)).toEqual(
            out.map((r) => r.text),
        );
    });

    it("skips a stub that names no item and syncs the others", async () => {
        setup([
            { gp: 1, isDue: true, next: NOW + D },
            { gp: 2, isDue: true, next: NOW + D },
        ]);
        stub(1).type = "Kanji";
        const out = await t.full();
        expect(world().bunpro).toEqual(["set 20 8", "set 20 7"]);
        expect(texts(out)).toBe(
            `gp2: stage 5 → 7, ${nexts(NOW + D, nextOf(2))}. Reason: due in Anki.`,
        );
    });

    it("leaves an item due in both", async () => {
        setup([{ gp: 2, isDue: true, next: NOW - H }]);
        await t.quick();
        expect(world().bunpro).toEqual([]);
        expect(world().refreshes).toBe(0);
    });

    describe("a card in a (re)learning step", () => {
        const learning = { cardType: 1, queue: 1 };

        it.each([1, 3])(
            "has its item lowered by one stage, whatever the interval (type %i)",
            async (cardType) => {
                setup([
                    { gp: 1, isDue: true, next: NOW + D, cardType, queue: 1 },
                ]);
                await t.quick();
                expect(world().bunpro).toEqual(["set 10 4"]);
            },
        );

        it("raises an item at stage 0 to 1, then lowers it to 0, due now", async () => {
            setup([
                { gp: 3, streak: 0, isDue: true, ...learning, next: NOW + H },
            ]);
            const id = review(3).id;
            const out = await t.quick();
            expect(world().bunpro).toEqual([`set ${id} 1`, `set ${id} 0`]);
            expect(review(3).streak).toBe(0);
            expect(nextOf(3)).toBeLessThanOrEqual(Date.now());
            // Told as one move: nothing of the raise in between.
            expect(texts(out)).toBe(
                `gp3: stage 0 → 0, ${nexts(NOW + H, nextOf(3))}. Reason: due in Anki.`,
            );
        });

        it("does the same for a stage 0 item Bunpro has no next date for", async () => {
            setup([
                { gp: 59, streak: 0, isDue: true, ...learning, next: null },
            ]);
            const id = review(59).id;
            await t.quick();
            expect(world().bunpro).toEqual([`set ${id} 1`, `set ${id} 0`]);
        });

        it("leaves a stage 0 item already due on Bunpro", async () => {
            setup([
                { gp: 60, streak: 0, isDue: true, ...learning, next: NOW - H },
            ]);
            await t.quick();
            expect(world().bunpro).toEqual([]);
        });

        it("lowers a stage 1 item with one write", async () => {
            setup([
                { gp: 61, streak: 1, isDue: true, ...learning, next: NOW + D },
            ]);
            const id = review(61).id;
            await t.quick();
            expect(world().bunpro).toEqual([`set ${id} 0`]);
        });

        it("doesn't lower a stage 0 item whose raising failed", async () => {
            setup([
                { gp: 62, streak: 0, isDue: true, ...learning, next: NOW + H },
            ]);
            world().failStage.add(1);
            const out = await t.quick();
            expect(world().bunpro).toEqual([]);
            expect(texts(out)).toContain("gp62: not moved to stage 0. Reason:");
            expect(texts(out)).not.toContain("due in Anki");
        });

        it("lowers 1 → 0 at the next check when the lowering of a stage 0 item failed", async () => {
            setup([
                { gp: 63, streak: 0, isDue: true, ...learning, next: NOW + H },
            ]);
            const id = review(63).id;
            world().failStage.add(0);
            const out = await t.quick();
            expect(world().bunpro).toEqual([`set ${id} 1`]);
            expect(review(63).streak).toBe(1);
            expect(texts(out)).toMatch(
                /^gp63: stage 0 → 1, next review .*\. Reason: moving it to stage 0 failed halfway \(.*\)\.$/,
            );
            world().failStage.clear();
            world().bunpro.length = 0;
            await t.quick();
            expect(world().bunpro).toEqual([`set ${id} 0`]);
            expect(review(63).streak).toBe(0);
        });
    });

    it("lowers an item Bunpro has no next date for", async () => {
        setup([{ gp: 56, isDue: true, next: null }]);
        await t.quick();
        expect(review(56).streak).toBe(7);
    });

    it("gives each of several items made due its own entry", async () => {
        setup([
            { gp: 57, isDue: true, next: NOW + D },
            { gp: 58, isDue: true, next: NOW + D },
        ]);
        const out = await t.quick();
        expect(out.map((r) => r.text)).toEqual(
            [57, 58].map(
                (gp) =>
                    `gp${gp}: stage 5 → 7, ${nexts(NOW + D, nextOf(gp))}. Reason: due in Anki.`,
            ),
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
        expect(review(17).streak).toBe(7);
    });
});

describe("rule 4: the stage of an item made due", () => {
    const dueInAnki = { isDue: true, next: NOW + D };

    // Under Later, 1 d gives stage 3, 4 d stage 5 and 400 d Master.
    it.each([
        { streak: 3, goodIvl: 1, stages: [4, 3] },
        { streak: 7, goodIvl: 1, stages: [3] },
        { streak: 0, goodIvl: 4, stages: [6, 5] },
        { streak: 12, goodIvl: 400, stages: [11] },
        { streak: 5, goodIvl: 400, stages: [12, 11] },
    ])(
        "ends due at the interval's stage (stage $streak, $goodIvl d)",
        async ({ streak, goodIvl, stages }) => {
            setup([{ gp: 1, ...dueInAnki, streak, goodIvl }]);
            const id = review(1).id;
            await t.quick();
            expect(world().bunpro).toEqual(
                stages.map((stage) => `set ${id} ${stage}`),
            );
            expect(nextOf(1)).toBeLessThanOrEqual(Date.now());
        },
    );

    it("logs the move as one, and has nothing to write afterwards", async () => {
        setup([{ gp: 1, ...dueInAnki, streak: 3, goodIvl: 1 }]);
        const out = await t.quick();
        expect(texts(out)).toBe(
            `gp1: stage 3 → 3, ${nexts(NOW + D, nextOf(1))}. Reason: due in Anki.`,
        );
        world().bunpro.length = 0;
        await t.quick();
        await t.full();
        expect(world().bunpro).toEqual([]);
    });

    it("uses the interval modifier in a quick check", async () => {
        // At x0.5, stage 6 (4 d) is the lowest of at least 3 d; at x1, stage 5.
        world().modifiers = { grammar: 0.5 };
        setup([{ gp: 1, ...dueInAnki, streak: 5, goodIvl: 3 }]);
        await t.quick();
        expect(world().bunpro).toEqual(["set 10 7", "set 10 6"]);
    });

    it("lowers from above at the next check when the lowering failed", async () => {
        setup([{ gp: 1, ...dueInAnki, streak: 3, goodIvl: 1 }]);
        world().failStage.add(3);
        const out = await t.quick();
        expect(world().bunpro).toEqual(["set 10 4"]);
        expect(nextOf(1)).toBeGreaterThan(Date.now());
        expect(texts(out)).toMatch(
            /^gp1: stage 3 → 4, next review .*\. Reason: moving it to stage 3 failed halfway \(.*\)\.$/,
        );
        world().failStage.clear();
        world().bunpro.length = 0;
        await t.quick();
        expect(world().bunpro).toEqual(["set 10 3"]);
        expect(nextOf(1)).toBeLessThanOrEqual(Date.now());
    });

    it("refreshes the due counts when a move fails halfway", async () => {
        setup([{ gp: 1, ...dueInAnki, streak: 3, goodIvl: 1 }]);
        world().failStage.add(3);
        await t.quick();
        expect(world().bunpro).toEqual(["set 10 4"]);
        expect(world().refreshes).toBe(1);
    });

    it("changes nothing when the raise fails", async () => {
        setup([{ gp: 1, ...dueInAnki, streak: 3, goodIvl: 1 }]);
        world().failStage.add(4);
        const out = await t.quick();
        expect(world().bunpro).toEqual([]);
        expect(texts(out)).toContain("gp1: not moved to stage 3. Reason:");
    });

    it("moves nothing in a quick check that can't read the interval modifiers", async () => {
        setup([{ gp: 1, ...dueInAnki, streak: 3, goodIvl: 1 }]);
        world().failPaths.set("/user", 500);
        vi.spyOn(console, "warn").mockImplementation(() => {});
        await t.quick();
        expect(world().bunpro).toEqual([]);
        expect(review(1).streak).toBe(3);
    });
});

describe("rule 6: an item due on both sides is at its interval's stage", () => {
    const dueInBoth = { gp: 1, isDue: true, next: NOW - H, goodIvl: 1 };

    // 1 d gives stage 3.
    it.each([
        { streak: 1, stages: [4, 3] },
        { streak: 7, stages: [3] },
    ])(
        "is moved there by a full check, still due (from stage $streak)",
        async ({ streak, stages }) => {
            setup([{ ...dueInBoth, streak }]);
            const out = await t.full();
            expect(world().bunpro).toEqual(
                stages.map((stage) => `set 10 ${stage}`),
            );
            expect(nextOf(1)).toBeLessThanOrEqual(Date.now());
            expect(texts(out)).toBe(
                `gp1: stage ${streak} → 3, ${nexts(NOW - H, nextOf(1))}. Reason: its Anki interval is 1 d.`,
            );
            world().bunpro.length = 0;
            await t.full();
            expect(world().bunpro).toEqual([]);
        },
    );

    it("is left alone by a quick check", async () => {
        setup([{ ...dueInBoth, streak: 7 }]);
        await t.full();
        world().bunpro.length = 0;
        review(1).streak = 7;
        await t.quick();
        expect(world().bunpro).toEqual([]);
    });

    it("is left alone mid-wrap-up", async () => {
        setup([{ ...dueInBoth, streak: 7, misses: 1, updated: NOW }]);
        await t.full();
        expect(world().bunpro).toEqual([]);
    });

    it("is lowered at the next check when the lowering after the raise failed", async () => {
        setup([{ ...dueInBoth, streak: 1 }]);
        world().failStage.add(3);
        const out = await t.full();
        expect(world().bunpro).toEqual(["set 10 4"]);
        expect(nextOf(1)).toBeGreaterThan(Date.now());
        expect(texts(out)).toContain("moving it to stage 3 failed halfway");
        world().failStage.clear();
        world().bunpro.length = 0;
        await t.quick();
        expect(world().bunpro).toEqual(["set 10 3"]);
        expect(nextOf(1)).toBeLessThanOrEqual(Date.now());
    });

    it("is moved back at once after its stage is changed on its page", async () => {
        setup([{ ...dueInBoth, streak: 3 }]);
        await t.full();
        world().bunpro.length = 0;
        review(1).streak = 7;
        await t.syncAfterAction([review(1).id]);
        expect(world().bunpro).toEqual(["set 10 3"]);
        expect(nextOf(1)).toBeLessThanOrEqual(Date.now());
    });
});

describe("rules 5 and 6: not due in Anki → not due on Bunpro, at the interval's stage", () => {
    it("raises a stage that is too low, with one write", async () => {
        // 10 d: stage 7 (12 d) is the lowest of at least 10 d.
        setup([{ gp: 5, streak: 3, due: DAY0 + 3, next: NOW + D }]);
        const out = await t.full();
        expect(world().bunpro).toEqual(["set 50 7"]);
        expect(texts(out)).toBe(
            `gp5: stage 3 → 7, ${nexts(NOW + D, nextOf(5))}. Reason: its Anki interval is 10 d.`,
        );
    });

    it("moves an item to the other rule's stage at the next full check, and back", async () => {
        // 10 d: stage 7 (12 d) under Later, stage 6 (8 d) under Earlier.
        setup([{ gp: 19, streak: 7, due: DAY0 + 3, next: NOW + 3 * D }]);
        await t.full();
        expect(world().bunpro).toEqual([]);
        t.stageRule.save("earlier");
        const out = await t.full();
        expect(review(19).streak).toBe(6);
        expect(texts(out)).toContain("gp19: stage 7 → 6, ");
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

    it("uses the vocab modifier for a vocab stub", async () => {
        // Anki's interval is 10 d: stage 6 at vocab's ×2, but 8 at grammar's
        // ×0.5 and 7 with none.
        world().modifiers = { grammar: 0.5, vocab: 2 };
        setup([{ gp: 17, due: DAY0 + 3, goodIvl: 10, next: NOW + 3 * D }]);
        stub(17).type = "Vocab";
        await t.full();
        expect(world().bunpro).toEqual(["set 170 6"]);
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

        // Raised during its wrap-up: dated ahead, the misses kept.
        const raised = { gp: 10, isDue: true, next: NOW + D, misses: 2 };
        /** Anki's log rows for both misses: it has heard them. */
        const heard = () =>
            [2, 1].forEach((ago) =>
                world().reviewLog.push({
                    cardId: 1000,
                    id: NOW - ago,
                    ease: 1,
                }),
            );

        it("makes due an item due in Anki but not on Bunpro, keeping its misses", async () => {
            setup([{ ...raised, queue: 1, due: Math.floor(NOW / 1000) - 60 }]);
            heard();
            const out = await t.quick();
            expect(world().bunpro).toEqual(["set 100 4"]);
            expect(nextOf(10)).toBeLessThanOrEqual(Date.now());
            expect(review(10).misses).toBe(2);
            expect(texts(out)).toBe(
                `gp10: stage 5 → 4, ${nexts(NOW + D, nextOf(10))}. Reason: due in Anki.`,
            );
            world().bunpro.length = 0;
            await t.full();
            expect(world().bunpro).toEqual([]);
        });

        it("sends the misses Anki lacks before moving it", async () => {
            setup([raised]);
            await t.full();
            expect(world().anki.filter((w) => w.startsWith("answer"))).toEqual([
                "answer 1000 1",
                "answer 1000 1",
            ]);
            expect(world().bunpro).toEqual([]);
            // Once Anki has it due again, a later check makes it due.
            stub(10).isDue = true;
            await t.quick();
            expect(world().bunpro).toEqual(["set 100 4"]);
        });

        it("moves it at once with the wrap-up switch off, as nothing is queued", async () => {
            t.saveExperiments({ ...t.loadExperiments(), wrapups: false });
            setup([raised]);
            await t.full();
            expect(world().bunpro).toEqual(["set 100 8", "set 100 7"]);
            expect(nextOf(10)).toBeLessThanOrEqual(Date.now());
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
                `gp70: stage 5 → 9, ${nexts(NOW - H, nextOf(70))}. Reason: not due in Anki, where its interval is 30 d (its card is ${blocked} in Anki).`,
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

    it("says there was none when Bunpro gave no next date", async () => {
        setup([{ gp: 59, due: DAY0 + 3, next: NOW - H }]);
        // The sync's read, then re-parking's.
        atHydrate(2, () => (review(59).next = null));
        const out = await t.full();
        expect(texts(out)).toBe(
            `gp59: stage 5 → 7, ${nexts(null, nextOf(59))}. Reason: not due in Anki, where its interval is 10 d.`,
        );
    });

    it("parks a review card at the stage of its interval when Anki wants it sooner", async () => {
        // 30 d: stage 9 (48 d), though Anki wants it tomorrow.
        setup([
            { gp: 61, streak: 1, due: DAY0 + 1, goodIvl: 30, next: NOW - H },
        ]);
        const out = await t.full();
        expect(world().bunpro).toEqual(["set 610 9"]);
        expect(texts(out)).toBe(
            `gp61: stage 1 → 9, ${nexts(NOW - H, nextOf(61))}. Reason: not due in Anki, where its interval is 30 d.`,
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

    it("parks an item all the same when Anki's day can't be read", async () => {
        setup([{ gp: 54, due: DAY0 + 3, next: NOW - H }]);
        world().before["statistics.getToday"] = () => {
            throw new Error("busy");
        };
        const out = await t.full();
        expect(world().bunpro).toEqual(["set 540 7"]);
        expect(texts(out)).toBe(
            `gp54: stage 5 → 7, ${nexts(NOW - H, nextOf(54))}. Reason: not due in Anki, where its interval is 10 d.`,
        );
    });

    it("parks an item all the same when Anki's day number is unknown", async () => {
        setup([{ gp: 32, due: DAY0 + 3, next: NOW - H }]);
        world().oldAnkiConnect = true;
        world().dayUnknown = true;
        const out = await t.full();
        expect(world().bunpro).toEqual(["set 320 7"]);
        expect(texts(out)).toBe(
            `gp32: stage 5 → 7, ${nexts(NOW - H, nextOf(32))}. Reason: not due in Anki, where its interval is 10 d.`,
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
        expect(texts(out)).toBe(
            `gp80: stage 12 → 12, ${nexts(NOW - H, nextOf(80))}. Reason: not due in Anki.`,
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
        // 02:00 on the day Anki has the item due, from its 4 AM: a date of
        // Bunpro's on that day isn't before Anki's.
        const night = new Date(2026, 11, 14, 2, 0).getTime();

        it("does nothing in a full check, even a few minutes before", async () => {
            vi.setSystemTime(night);
            setup([
                { gp: 11, streak: 7, due: DAY0 + 1, next: night + 30 * 60e3 },
            ]);
            await t.full();
            expect(world().bunpro).toEqual([]);
        });

        it("does nothing a millisecond before release", async () => {
            vi.setSystemTime(night);
            setup([{ gp: 33, streak: 7, due: DAY0 + 1, next: night + 1 }]);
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

describe("a date before Anki's: the stage is set again", () => {
    const again = ["set 10 5", "set 10 6"];
    const date = (ms: number) => new Date(ms).toDateString();
    /** The day `days` after the 13th, at `hour`. */
    const later = (days: number, hour = 10, minute = 0) =>
        new Date(2026, 11, 13 + days, hour, minute).getTime();
    /** A full check at `now`, Anki's due day `dueIn` days on; its writes. */
    async function checkAt(now: number, dueIn: number) {
        vi.setSystemTime(now);
        stub(1).due = DAY0 + dueIn;
        world().bunpro.length = 0;
        await t.full();
        return [...world().bunpro];
    }
    /**
     * Stage 6 (8 d), set at 10:00 today for a 9 d interval, as `rounding`
     * dates it.
     */
    function set(rounding: "daily" | "hourly" = "daily") {
        world().rounding = rounding;
        t.stageRule.save("earlier");
        const next = later(8, rounding === "daily" ? 3 : 10);
        setup([{ gp: 1, streak: 6, goodIvl: 9, due: DAY0 + 9, next }]);
    }

    describe.each(["daily", "hourly"] as const)(
        "with %s timing",
        (rounding) => {
            it("sets it on day 1 only, giving Anki's date", async () => {
                set(rounding);
                for (let day = 0; day <= 8; day++) {
                    expect(await checkAt(later(day), 9 - day)).toEqual(
                        day === 1 ? again : [],
                    );
                    if (day >= 1) expect(date(nextOf(1))).toBe(date(later(9)));
                }
                // Due in Anki now. Daily timing released it at 3 AM; hourly
                // only would at 10:00, so rule 4 makes it due.
                stub(1).isDue = true;
                expect(await checkAt(later(9, 5), 0)).toEqual(
                    rounding === "daily" ? [] : ["set 10 7", "set 10 6"],
                );
                expect(nextOf(1)).toBeLessThanOrEqual(Date.now());
            });

            it("sets it once when the script comes back on day 3", async () => {
                set(rounding);
                await checkAt(later(0), 9);
                for (let day = 3; day <= 8; day++)
                    expect(await checkAt(later(day), 9 - day)).toEqual(
                        day === 3 ? again : [],
                    );
            });
        },
    );

    it("sets it once under Later after a wrap-up dated it early", async () => {
        // 7 d: stage 6, but the wrap-up put it half as far.
        setup([
            {
                gp: 1,
                streak: 6,
                goodIvl: 7,
                due: DAY0 + 7,
                next: later(4, 3),
            },
        ]);
        expect(await checkAt(NOW, 7)).toEqual(again);
        expect(await checkAt(NOW + H, 7)).toEqual([]);
        expect(await checkAt(later(1), 6)).toEqual([]);
    });

    it("says so, with Anki's date", async () => {
        set();
        vi.setSystemTime(later(1));
        stub(1).due = DAY0 + 8;
        const before = nextOf(1);
        const out = await t.full();
        expect(texts(out)).toBe(
            `gp1: stage 6 → 6, ${nexts(before, nextOf(1))}. Reason: due in Anki ${when(dayStart(DAY0 + 8))}.`,
        );
        expect(world().refreshes).toBe(1);
    });

    it.each([
        ["suspended", -1],
        ["buried", -2],
    ])("sets it for a %s card, saying it is", async (state, queue) => {
        set();
        vi.setSystemTime(later(1));
        Object.assign(stub(1), { queue, due: DAY0 + 8 });
        const out = await t.full();
        expect(world().bunpro).toEqual(again);
        expect(texts(out)).toContain(`(its card is ${state} in Anki)`);
    });

    it("sets it in a check of the reviews a change on the page names", async () => {
        set();
        vi.setSystemTime(later(1));
        stub(1).due = DAY0 + 8;
        await t.syncAfterAction([review(1).id]);
        expect(world().bunpro).toEqual(again);
    });

    it("isn't forced if the date changed since it was read", async () => {
        set();
        atHydrate(2, () => (review(1).next = later(8, 12)));
        expect(await checkAt(later(1), 8)).toEqual([]);
    });

    it("does nothing, and reports nothing, with Anki's day number unknown", async () => {
        set();
        world().oldAnkiConnect = true;
        world().dayUnknown = true;
        vi.setSystemTime(later(1));
        stub(1).due = DAY0 + 8;
        const out = await t.full();
        expect(world().bunpro).toEqual([]);
        expect(texts(out)).toBe(
            "Nothing to change: Bunpro matches Anki for the bridged item.",
        );
    });

    it.each([
        [5, "gp1: not moved to stage 6. Reason:"],
        [6, "moving it to stage 6 failed halfway"],
    ])("reports a failure to set stage %i", async (failing, failure) => {
        set();
        world().failStage.add(failing);
        vi.setSystemTime(later(1));
        stub(1).due = DAY0 + 8;
        const out = await t.full();
        expect(texts(out)).toContain(failure);
    });

    describe.each(["daily", "hourly"] as const)(
        "writes nothing an hour later (%s timing)",
        (rounding) => {
            it.each(
                [0, 4, 23].flatMap((rollover) =>
                    [
                        [0, 30],
                        [2, 0],
                        [3, 30],
                        [10, 0],
                        [23, 30],
                    ].map(
                        ([hour = 0, minute = 0]) =>
                            [rollover, hour, minute] as const,
                    ),
                ),
            )("with Anki's day at %i, now %i:%i", async (rollover, h, m) => {
                const now = later(0, h, m);
                vi.setSystemTime(now);
                world().rounding = rounding;
                world().rolloverHour = rollover;
                setup([{ gp: 1, streak: 6, goodIvl: 7, next: now + 3 * D }]);
                expect(await checkAt(now, 7)).toEqual(again);
                const dueAt = dayStart(DAY0 + 7);
                // The fake's today is always DAY0: recount past a rollover.
                vi.setSystemTime(now + H);
                const dueIn = Math.round((dueAt - dayStart(DAY0)) / D);
                expect(await checkAt(now + H, dueIn)).toEqual([]);
            });
        },
    );

    describe.each(["daily", "hourly"] as const)(
        "with Anki's day starting at 10 (%s timing)",
        (rounding) => {
            // Full checks at half past, the first at `from` o'clock today.
            it.each([0, 13])(
                "sets it once, not before Anki's day (from %i)",
                async (from) => {
                    world().rounding = rounding;
                    world().rolloverHour = 10;
                    setup([
                        { gp: 1, streak: 6, goodIvl: 8, next: NOW + 3 * D },
                    ]);
                    const dueAt = later(8, 10);
                    const sets: string[][] = [];
                    for (let hour = from; hour < 72; hour++) {
                        const now = later(0, hour, 30);
                        vi.setSystemTime(now);
                        // The fake's today is always DAY0.
                        const dueIn = Math.round((dueAt - dayStart(DAY0)) / D);
                        const writes = await checkAt(now, dueIn);
                        if (writes.length > 0) sets.push(writes);
                    }
                    expect(sets).toEqual([again]);
                    // Set in the first check from 10:00, when Anki's day starts.
                    const hourly = later(8, Math.max(from, 10));
                    expect(nextOf(1)).toBe(
                        rounding === "hourly" ? hourly : later(8, 3),
                    );
                },
            );
        },
    );

    // On both sides of the browser's zone, wherever the tests run.
    describe.each([
        "Pacific/Kiritimati",
        "Asia/Kolkata",
        "UTC",
        "America/St_Johns",
        "Pacific/Pago_Pago",
    ])("with the account in %s", (timeZone) => {
        it.each(["daily", "hourly"] as const)(
            "sets it exactly once (%s timing)",
            async (rounding) => {
                world().timeZone = timeZone;
                world().rounding = rounding;
                setup([{ gp: 1, streak: 6, goodIvl: 8, next: NOW + 3 * D }]);
                const sets: string[][] = [];
                for (let hour = 0; hour < 72; hour++) {
                    const now = NOW + hour * H;
                    vi.setSystemTime(now);
                    const dueIn = Math.round(
                        (later(8, 4) - dayStart(DAY0)) / D,
                    );
                    const writes = await checkAt(now, dueIn);
                    if (writes.length > 0) sets.push(writes);
                }
                expect(sets).toEqual([again]);
                expect(new Date(nextOf(1)).setHours(0)).toBeGreaterThanOrEqual(
                    new Date(later(8)).setHours(0),
                );
            },
        );
    });
});

describe("rule 3: answers given elsewhere reach Anki", () => {
    const notices = () => world().notices.map((n) => n.text);
    /** An answer's entry, by its reason. */
    const sent = (gp: number, grade: "Good" | "Again", why: string): unknown =>
        expect.stringMatching(
            new RegExp(
                `^gp${gp}: ${grade} sent to Anki → .*?\\. Reason: ${why.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`,
            ),
        );
    /** The entry of the move after a review's answers. */
    const moved = (gp: number): unknown =>
        expect.stringMatching(new RegExp(`^gp${gp}: stage \\d+ → \\d+, `));
    /** An Again that put the stub into its relearning step. */
    const again = (name: string): unknown =>
        expect.stringMatching(
            new RegExp(`^${name}: Again sent to Anki → relearning, next step `),
        );
    /** Why an answer from Bunpro's history was sent. */
    const inHistory = (verb: string, span = "24 hours") =>
        `${verb} on another device in the last ${span}; exact time unknown.`;
    const correct = inHistory("answered Correct");
    const lastSession = inHistory("answered Correct", "session");
    /** Why an older answer, standing for one review or several, was sent. */
    const older = (counts: string) =>
        `1 review on another device, older than 24 hours (${counts}); time unknown.`;
    const olders = (n: number, counts: string) =>
        `${n} reviews on another device, older than 24 hours (${counts}), sent as one; times and order unknown.`;
    const CAVEAT =
        " You've reviewed this over 100 times, so the Missed count may not be accurate.";
    /** The switches as Settings names them, without the brackets. */
    const SWITCHES = {
        wrapups: "Recover answers from unfinished wrap-ups",
        lastSession: "Recover answers from the last session",
        last24h: "Recover answers from the last 24 hours",
        older: "Recover answers older than 24 hours",
    };
    const notSent = (
        key: keyof typeof SWITCHES,
        ...grades: ("Good" | "Again")[]
    ) =>
        `gp20: ${grades.length} ${grades.length === 1 ? "answer" : "answers"} not sent to Anki (${grades.join(", ")}). Reason: "${SWITCHES[key]}" is off in Experiments.`;
    /** What the Recover buttons of the entries hold, in order. */
    const recoveries = () =>
        world().notices.flatMap((n) => (n.recover ? [n.recover] : []));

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

    it("counts a reset card scheduled again meanwhile as in step", async () => {
        setup([
            { gp: 70, queue: 0, due: 1, next: NOW + 9 * D },
            { gp: 2, due: DAY0 + 3, next: NOW + 3 * D, goodIvl: 4 },
        ]);
        // After the check read the card as new, before it reads it again.
        atHydrate(1, () => (stub(70).cardType = 2));
        expect((await t.full()).map((r) => r.text)).toEqual([
            "Nothing to change: Bunpro matches Anki for all 2 bridged items.",
        ]);
        expect(world().bunpro).toEqual([]);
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
            sent(20, "Good", older("Correct")),
            moved(20),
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
            sent(21, "Again", older("Missed")),
            sent(21, "Good", older("Missed")),
            moved(21),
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
            sent(28, "Again", older("Missed")),
            sent(28, "Good", older("Missed")),
            moved(28),
            sent(29, "Good", older("Correct")),
            moved(29),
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
        expect(world().notices.map((n) => n.kind)).toEqual(["ok", "ok"]);
        expect(notices()[0]).toEqual(sent(22, "Good", olders(2, "2 Correct")));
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
                sent(20, "Good", correct),
                sent(20, "Again", inHistory("Missed")),
                sent(20, "Good", inHistory("passed its wrap-up")),
                sent(20, "Good", lastSession),
                moved(20),
            ]);
            expect(world().notices.map((n) => n.kind)).toEqual(
                Array(5).fill("ok"),
            );
            expect(world().bunpro).toEqual(["set 200 7"]);
            // Both routes, once.
            expect(world().historyFetches).toBe(2);
        });

        it("gives each answer of a miss between correct ones its own entry", async () => {
            elsewhere(20, 14, 2);
            answeredElsewhere(20, 4, true);
            answeredElsewhere(20, 3, false);
            answeredElsewhere(20, 2, true);
            answeredElsewhere(20, 1, true);
            await t.full();
            expect(notices()).toEqual([
                sent(20, "Good", correct),
                sent(20, "Again", inHistory("Missed")),
                sent(20, "Good", inHistory("passed its wrap-up")),
                sent(20, "Good", correct),
                sent(20, "Good", lastSession),
                moved(20),
            ]);
        });

        it("times each answer by Bunpro's hour, the inferred one just before the oldest", async () => {
            elsewhere(20, 13, 2);
            answeredElsewhere(20, 5, false);
            answeredElsewhere(20, 2, true);
            world().refuse.add(2000);
            await t.full();
            const hour = Math.floor(NOW / H) * H;
            // The older answer, inferred, has no hour: it sorts just before
            // the oldest history answer. Each says where it's from.
            const waiting = (await t.loadAnswers()).filter(
                (a) => a.reviewId === 200,
            );
            expect(waiting).toMatchObject([
                { at: hour - 5 * H - 1, grade: 3 },
                { at: hour - 5 * H + 1, grade: 1 },
                { at: hour - 5 * H + 2, grade: 3 },
                { at: hour - 2 * H + 3, grade: 3 },
            ]);
            expect(waiting.map((w) => w.source)).toEqual([
                { kind: "older", reviews: 1, missed: 0 },
                { kind: "last24h" },
                { kind: "last24h" },
                { kind: "lastSession" },
            ]);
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
            expect(notices()).toEqual([sent(20, "Good", correct), moved(20)]);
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
                Array(4).fill("ok"),
            );
            expect(notices()).toEqual([
                sent(20, "Again", olders(2, "1 Correct, 1 Missed")),
                sent(20, "Good", olders(2, "1 Correct, 1 Missed")),
                sent(20, "Good", lastSession),
                moved(20),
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
                    sent(20, "Good", older("Missed")),
                    moved(20),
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
                    sent(20, "Good", inHistory("passed its wrap-up")),
                    sent(20, "Again", inHistory("Missed", "session")),
                    sent(
                        20,
                        "Good",
                        inHistory("passed its wrap-up", "session"),
                    ),
                    moved(20),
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

            it("sends an Again for each, an entry each, and leaves the item", async () => {
                inWrapup(3);
                await t.full();
                expect(answers()).toEqual(["answer 2000 1", "answer 2000 1"]);
                expect(wrapupNotices().map((n) => n.text)).toEqual(
                    Array(2).fill(
                        sent(
                            20,
                            "Again",
                            "Missed on another device, still in wrap-up; exact time unknown.",
                        ),
                    ),
                );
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
                    notSent("wrapups", ...Array<"Again">(n).fill("Again"));
                const told = (out: { text: string }[]) =>
                    out
                        .map((r) => r.text)
                        .filter((t) => t.includes("not sent"));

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
                    // No error either: the item isn't reported at all.
                    expect(texts(await t.full())).toBe(
                        "Nothing to change: Bunpro matches Anki for the bridged item.",
                    );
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
                expect(
                    (await t.loadAnswers()).map((a) => [a.grade, a.source]),
                ).toEqual([
                    [3, { kind: "lastSession" }],
                    [1, { kind: "last24h" }],
                    [3, { kind: "last24h" }],
                    [3, { kind: "last24h" }],
                ]);
            });

            it("tells each source apart, with no warning when everything came from the history", async () => {
                elsewhere(20, 12, 1);
                answeredElsewhere(20, 1, true);
                answeredElsewhere(20, 30, false, Number.MAX_SAFE_INTEGER);
                await t.full();
                expect(world().notices.map((n) => n.kind)).toEqual(
                    Array(4).fill("ok"),
                );
                expect(notices()).toEqual([
                    sent(20, "Again", inHistory("Missed", "session")),
                    sent(
                        20,
                        "Good",
                        inHistory("passed its wrap-up", "session"),
                    ),
                    sent(20, "Good", correct),
                    moved(20),
                ]);
            });

            it("counts an answer both lists have under the last session when the last 24 hours are off", async () => {
                threeAnswers();
                off("last24h");
                world().refuse.add(2000);
                await t.full();
                expect(recoveries()).toMatchObject([
                    {
                        source: "last24h",
                        part: { sent: 0, left: 2, grades: [3, 1, 3] },
                    },
                ]);
                expect((await t.loadAnswers()).map((a) => a.source)).toEqual([
                    { kind: "lastSession" },
                ]);
            });

            it("counts no more missed older reviews than there are", async () => {
                // The accuracy says 6 misses, but only 2 reviews are older.
                elsewhere(20, 12, 6);
                world().refuse.add(2000);
                await t.full();
                expect((await t.loadAnswers()).map((a) => a.source)).toEqual(
                    Array(2).fill({ kind: "older", reviews: 2, missed: 2 }),
                );
            });

            it("counts the older answers left out under their own switch", async () => {
                elsewhere(20, 13, 2);
                answeredElsewhere(20, 1, true);
                off("older");
                world().refuse.add(2000);
                await t.full();
                expect(recoveries()).toMatchObject([
                    {
                        source: "older",
                        part: { sent: 0, left: 2, grades: [1, 3], missed: 1 },
                    },
                ]);
                expect((await t.loadAnswers()).map((a) => a.source)).toEqual([
                    { kind: "lastSession" },
                ]);
            });

            it("says what each switch that is off left out, and what it would have sent", async () => {
                elsewhere(20, 14, 2);
                answeredElsewhere(20, 3, true);
                answeredElsewhere(20, 2, false);
                answeredElsewhere(20, 1, true);
                off("last24h", "older");
                await t.full();
                expect(world().notices.map((n) => n.kind)).toEqual(
                    Array(4).fill("ok"),
                );
                expect(notices()).toEqual([
                    notSent("last24h", "Good", "Again", "Good"),
                    notSent("older", "Good"),
                    sent(20, "Good", lastSession),
                    moved(20),
                ]);
            });

            it("leaves out the answers only the last 24 hours list, without taking them for older ones", async () => {
                threeAnswers();
                off("last24h");
                await t.full();
                expect(answers()).toEqual(["answer 2000 3"]);
                expect(notices()).toEqual([
                    notSent("last24h", "Good", "Again", "Good"),
                    sent(20, "Good", lastSession),
                    moved(20),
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
                    notSent("lastSession", "Good"),
                    sent(20, "Good", correct),
                    moved(20),
                ]);
            });

            it("tells an answer of both lists under the last session when both are off", async () => {
                elsewhere(20, 11, 1);
                answeredElsewhere(20, 1, true);
                off("lastSession", "last24h");
                const out = await t.full();
                expect(answers()).toEqual([]);
                expect(out.map((r) => r.text)).toEqual([
                    notSent("lastSession", "Good"),
                ]);
            });

            it("says an answer of both lists is from the last 24 hours when only the last session is off", async () => {
                elsewhere(20, 11, 1);
                answeredElsewhere(20, 1, true);
                off("lastSession");
                await t.full();
                expect(answers()).toEqual(["answer 2000 3"]);
                expect(notices()).toEqual([
                    sent(20, "Good", correct),
                    moved(20),
                ]);
            });

            it("tells an answer of both lists under the last session when both are on", async () => {
                elsewhere(20, 11, 1);
                answeredElsewhere(20, 1, true);
                await t.full();
                expect(answers()).toEqual(["answer 2000 3"]);
                expect(notices()).toEqual([
                    sent(20, "Good", lastSession),
                    moved(20),
                ]);
            });

            it("tells an answer only the last 24 hours list as not sent from them when they are off", async () => {
                elsewhere(20, 12, 1);
                answeredElsewhere(20, 2, true);
                // A later session within the 24 hours, so the last session lacks it.
                answeredElsewhere(20, 1, true, Number.MAX_SAFE_INTEGER);
                off("last24h");
                await t.full();
                expect(answers()).toEqual(["answer 2000 3"]);
                expect(notices()).toEqual([
                    notSent("last24h", "Good"),
                    sent(20, "Good", lastSession),
                    moved(20),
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
                    notSent("older", "Again", "Good"),
                    sent(20, "Good", lastSession),
                    moved(20),
                ]);
            });

            it("leaves nothing out when every switch is on", async () => {
                elsewhere(20, 11, 1);
                answeredElsewhere(20, 1, true);
                world().refuse.add(2000);
                await t.full();
                expect(recoveries()).toEqual([]);
                expect((await t.loadAnswers()).map((a) => a.source)).toEqual([
                    { kind: "lastSession" },
                ]);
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

            it("sends nothing and records the counts when all are off, telling each source as not sent", async () => {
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
                    notSent("lastSession", "Good"),
                    notSent("last24h", "Good", "Again", "Good"),
                    notSent("older", "Good"),
                ]);
                // Found once: the counts match Bunpro's now.
                world().anki.length = 0;
                expect(texts(await t.full())).not.toContain("not sent");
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
                    notSent("lastSession", "Good"),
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
                    notSent("lastSession", "Good"),
                    notSent("last24h", "Good"),
                ]);
            });

            it("counts the answers, not the reviews, of older ones left out past 100", async () => {
                elsewhere(20, 101, 2);
                off("lastSession", "last24h", "older");
                const out = await t.full();
                expect(answers()).toEqual([]);
                expect(out.map((r) => r.text)).toEqual([
                    notSent("older", "Again", "Good"),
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
                    Array(3).fill("ok"),
                );
                expect(notices()).toEqual([
                    sent(20, "Good", older("Correct")),
                    sent(20, "Good", lastSession),
                    moved(20),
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
                    sent(20, "Good", older("Correct")),
                    moved(20),
                ]);
            });

            it("tells several older answers, with no history", async () => {
                elsewhere(20, 13, 2);
                await t.full();
                expect(world().notices.map((n) => n.kind)).toEqual(
                    Array(3).fill("ok"),
                );
                expect(notices()).toEqual([
                    sent(20, "Again", olders(3, "2 Correct, 1 Missed")),
                    sent(20, "Good", olders(3, "2 Correct, 1 Missed")),
                    moved(20),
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
                world().failSet.add(200);
                await t.full();
                // Only the entry of the move that failed is an error.
                expect(world().notices.map((n) => n.kind)).toEqual([
                    "ok",
                    "error",
                ]);
                expect(notices()[1]).toContain("gp20: not moved to stage 7.");
            });

            it("says the Missed count may not be accurate past 100 answers", async () => {
                elsewhere(20, 101, 2);
                await t.full();
                expect(notices()[0]).toEqual(
                    sent(
                        20,
                        "Again",
                        olders(91, "90 Correct, 1 Missed") + CAVEAT,
                    ),
                );
            });

            it("says so past 100 answers when none were Missed", async () => {
                elsewhere(20, 101, 1);
                await t.full();
                expect(notices()[0]).toEqual(
                    sent(20, "Good", olders(91, "91 Correct") + CAVEAT),
                );
            });

            it("gives the count as is at 100 answers", async () => {
                elsewhere(20, 100, 2);
                await t.full();
                expect(notices()[0]).toEqual(
                    sent(20, "Again", olders(90, "89 Correct, 1 Missed")),
                );
            });

            // 91 answers and notices: over the 5 s default when the test
            // workers compete for the CPU.
            it("tells nothing of older answers when all come from the history", async () => {
                elsewhere(20, 101, 0);
                for (let i = 0; i < 91; i++)
                    answeredElsewhere(20, 1 + (i % 20), true);
                await t.full();
                const from = (span: string) =>
                    notices().filter((n) => n.includes(`in the last ${span};`));
                expect(from("session")).toHaveLength(5);
                expect(from("24 hours")).toHaveLength(86);
                // One entry for each of the 91 answers, then the move.
                expect(notices()).toHaveLength(92);
                expect(notices().join()).not.toContain("older");
                expect(world().notices.map((n) => n.kind)).toEqual(
                    Array(92).fill("ok"),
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
                    sent(20, "Again", olders(2, "1 Correct, 1 Missed")),
                );
                expect(warn).toHaveBeenCalledTimes(1);
            });
        });
    });

    describe("answers stored by 1.0.x, which don't say where they're from", () => {
        const none = { sent: 0, left: 0, grades: [] };
        /** The answers of gp20's review, found by syncing and stored with Bunpro's state. */
        const stored = async (
            grades: (1 | 3)[],
            older = none as { sent: number; left: number; grades: (1 | 3)[] },
        ) => {
            setup([{ gp: 20, due: DAY0 + 3, next: NOW + 3 * D }]);
            const review = {
                id: 200,
                item: { type: "GrammarPoint" as const, id: 20 },
                streak: 5,
                nextReview: null,
                timesStudied: 11,
                accuracy: 90,
                recurringMastered: false,
                updatedAt: null,
                startedAt: null,
                pendingMisses: 0,
                fsrs: false,
            };
            const sources = { last24h: none, lastSession: none, older };
            const found = { answered: 1, fromHistory: 0, sources };
            for (const [i, grade] of grades.entries())
                await t.saveAnswer({
                    reviewId: 200,
                    grade,
                    at: NOW + i,
                    review,
                    ...(i === grades.length - 1 ? { found } : {}),
                });
            await t.settled();
        };

        it("are sent, as from another device", async () => {
            await stored([3, 1, 3]);
            expect(answers()).toHaveLength(3);
            expect(notices()).toEqual([
                sent(20, "Good", "answered Correct on another device."),
                sent(20, "Again", "Missed on another device."),
                sent(20, "Good", "passed its wrap-up on another device."),
                moved(20),
            ]);
        });

        it("still tell what a switch left out, with its button", async () => {
            await stored([3], { sent: 0, left: 2, grades: [1, 3] });
            expect(notices()).toEqual([
                sent(20, "Good", "answered Correct on another device."),
                notSent("older", "Again", "Good"),
                moved(20),
            ]);
            expect(recoveries()).toMatchObject([{ source: "older" }]);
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
            "gp36: Good not sent to Anki yet. Reason: Anki refused it (card open in Anki's reviewer?); it will be retried.",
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
        // The Again that reached Anki is told as it was sent.
        expect(notices()).toEqual([
            again("gp38"),
            "Answer not sent to Anki yet: AnkiConnect answerCards: Anki closed It will be retried.",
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
            "gp39: Good not sent to Anki. Reason: its card is suspended; unsuspend it to keep it in step.",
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
        // Told of the Again Anki took and the refusal; nothing follows on
        // Bunpro, for the run isn't over.
        expect(notices()).toEqual([
            again("gp37"),
            "gp37: Good not sent to Anki yet. Reason: Anki refused it (card open in Anki's reviewer?); it will be retried.",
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
        expect(texts(out)).not.toContain("Anki schedule kept");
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
        expect(texts(out)).not.toContain("Anki schedule kept");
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
        texts(out).includes("Anki schedule kept. Reason: reset on Bunpro");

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
            'gp106: 1 answer not sent to Anki (Good). Reason: "',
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
        expect(world().notices[0]?.text).toContain(
            "gp112: Anki schedule kept.",
        );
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

describe("an Again from before a reset, at a later sync", () => {
    const STARTED = NOW - 2 * H;
    /**
     * Anki has an open Again, taken at `againAt`. A sync tells of the reset at
     * STARTED; then the item is missed on another device, its wrap-up passed
     * there or not, and the next sync finds that.
     */
    const missedAfterReset = async (againAt: number, passed: boolean) => {
        setup([{ gp: 20, due: DAY0 + 3, next: NOW + 3 * D }]);
        world().reviewLog.push({ cardId: 2000, id: againAt, ease: 1 });
        resetOnBunpro(20, STARTED);
        await t.full();
        expect(world().anki).toEqual(["counts 2001 0/0"]);
        world().anki.length = 0;
        vi.setSystemTime(NOW + 2 * H);
        if (passed) {
            Object.assign(review(20), { studied: 1, acc: 0 });
            answeredElsewhere(20, 1, false);
        } else review(20).misses = 1;
        await t.full();
    };

    it("sends an Again for a miss still in wrap-up", async () => {
        await missedAfterReset(STARTED - 1, false);
        expect(answers()).toEqual(["answer 2000 1"]);
    });

    it("sends Again, then Good for a wrap-up passed elsewhere", async () => {
        await missedAfterReset(STARTED - 1, true);
        expect(answers()).toEqual(["answer 2000 1", "answer 2000 3"]);
    });

    it.each([
        ["at the reset", STARTED],
        ["after it", STARTED + 1],
    ])("takes an Again %s as the miss still in wrap-up", async (_, againAt) => {
        await missedAfterReset(againAt, false);
        expect(answers()).toEqual([]);
    });

    it.each([
        ["at the reset", STARTED],
        ["after it", STARTED + 1],
    ])(
        "sends only the Good of a passed wrap-up, with an Again %s",
        async (_, againAt) => {
            await missedAfterReset(againAt, true);
            expect(answers()).toEqual(["answer 2000 3"]);
        },
    );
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
        expect(texts(out)).toContain("gp121: Anki schedule kept.");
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
        expect(world().notices[0]?.text).toContain(
            "gp300: Anki schedule kept.",
        );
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
        expect(world().bunpro).toEqual([]); // the quick check leaves rules 5 and 6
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
        expect(texts(await t.quick())).toContain(
            "gp370: not synced. Reason: not found",
        );
        await t.syncAfterAction([review(371).id]);
        expect(world().gm.get("syncWarned")).toEqual(["3700:removed"]);
        expect(texts(await t.quick())).not.toContain(
            "gp370: not synced. Reason: not found",
        );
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
        expect(world().bunpro).toEqual([]); // the quick check leaves rules 5 and 6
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
        expect(texts(await t.quick())).toContain(
            "gp373: not synced. Reason: not found",
        );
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
            "gp40: not synced. Reason: not found on Bunpro; unbridge it from its page.",
        );
    });

    it("follows a new review of the same item", async () => {
        setup([{ gp: 41, isDue: true, next: NOW + D }]);
        review(41).id = 999;
        const out = await t.full();
        expect(stub(41).reviewId).toBe(999);
        expect(texts(out)).toContain("Bunpro gave the item a new review");
    });

    it("goes on after one item fails", async () => {
        setup([
            { gp: 42, isDue: true, next: NOW + D },
            { gp: 43, isDue: true, next: NOW + D },
        ]);
        world().failSet.add(420);
        const out = await t.full();
        expect(review(43).streak).toBe(7);
        expect(texts(out)).toContain("gp42: not moved to stage 7. Reason:");
        expect(out.map((r) => r.kind)).toEqual(["error", "ok"]);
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
        expect(out[0]?.text).toMatch(/^gp42: not moved to stage 7\. /);
        expect(out[1]?.text).toMatch(/^gp46: not synced\. /);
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
        expect(review(47).streak).toBe(7);
        expect(texts(out)).toContain(
            "gp46: not synced. Reason: its stub was written by a newer version of this script; update the script.",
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

    it("reports another Bunpro account on every manual run, even once told", async () => {
        setup([{ gp: 49, isDue: true, next: NOW + D }]);
        world().userId = 2;
        const mismatch = "signed in to Bunpro as user2";
        expect(texts(await t.quick())).toContain(mismatch);
        expect(texts(await t.full())).toContain(mismatch);
        expect(texts(await t.full())).toContain(mismatch);
    });

    it("reports each problem once in automatic runs, every time in manual ones", async () => {
        setup([{ gp: 48, isDue: true, next: NOW + D }]);
        world().reviews.delete(48);
        expect(texts(await t.quick())).toContain(
            "gp48: not synced. Reason: not found on Bunpro",
        );
        expect(texts(await t.quick())).toBe("");
        expect(texts(await t.full())).toContain(
            "gp48: not synced. Reason: not found on Bunpro",
        );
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
            "gp49: not moved to stage 7. Reason: Bunpro has no review 490 for this item any more.",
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
        expect(world().bunpro).toEqual([]); // the quick check leaves rules 5 and 6
        expect(texts((await manual) ?? [])).toContain("gp50: stage 5 → ");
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
        expect(world().bunpro).toEqual(["set 520 8", "set 520 7"]);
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
            await viWaitFor(() => expect(review(53).streak).toBe(7));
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
        expect(review(81).streak).toBe(7);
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
        expect(review(85).streak).toBe(7);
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
        expect(review(93).streak).toBe(7);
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

describe("rule 2: new in Anki → removed from Bunpro's reviews", () => {
    const forgotten = { queue: 0, due: 1, streak: 6, next: NOW + 9 * D };

    it.each(["quick", "full"] as const)(
        "a %s check removes a forgotten stub's item once, and zeroes the counts",
        async (kind) => {
            setup([{ gp: 70, ...forgotten, counts: "10/2" }]);
            const out = await t[kind]();
            expect(texts(out)).toBe(
                `gp70: removed from Bunpro reviews, was stage 6, next review ${when(NOW + 9 * D)}. Reason: it's new in Anki.`,
            );
            expect(world().notices[0]?.stats?.[0]).toMatchObject({
                reviewId: 700,
                review: {
                    before: {
                        streak: 6,
                        nextReview: new Date(NOW + 9 * D).toISOString(),
                    },
                    after: { streak: review(70).streak, nextReview: null },
                },
            });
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

    it("gives each of several removed items its own entry", async () => {
        setup([
            { gp: 71, ...forgotten },
            { gp: 72, ...forgotten },
        ]);
        const out = await t.quick();
        expect(out.map((r) => r.text)).toEqual(
            [71, 72].map(
                (gp) =>
                    `gp${gp}: removed from Bunpro reviews, was stage 6, next review ${when(NOW + 9 * D)}. Reason: it's new in Anki.`,
            ),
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
            "gp75: not synced. Reason: its stub was never scheduled in Anki; unbridge it and bridge it again.",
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
        expect(texts(out)).toContain("gp77: not synced. Reason:");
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
        expect(texts(out)).toBe(
            `gp80: added back to Bunpro reviews, stage 0 → 7, next review ${when(nextOf(80))}. Reason: it isn't new in Anki.`,
        );
        expect(world().notices[0]?.stats?.[0]?.review).toMatchObject({
            before: { streak: 0, nextReview: null },
            after: {
                streak: review(80).streak,
                nextReview: new Date(nextOf(80)).toISOString(),
            },
        });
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

    it("leaves an item at its stage, still due, when it is due in Anki", async () => {
        setup([{ gp: 82, ...removed, ...later, isDue: true }]);
        const out = await t.quick();
        expect(world().bunpro).toEqual(["add 820", "set 820 8", "set 820 7"]);
        expect(world().notices[0]?.stats?.[0]?.review).toMatchObject({
            before: { streak: 0, nextReview: null },
            after: {
                streak: 7,
                nextReview: new Date(nextOf(82)).toISOString(),
            },
        });
        expect(nextOf(82)).toBeLessThanOrEqual(Date.now());
        expect(texts(out)).toBe(
            `gp82: added back to Bunpro reviews, stage 0 → 7, next review ${when(nextOf(82))}. Reason: it isn't new in Anki.`,
        );
        // In step: nothing more.
        world().bunpro.length = 0;
        await t.full();
        expect(world().bunpro).toEqual([]);
    });

    it.each([
        {
            failing: 8,
            writes: ["add 820"],
            failure: "gp82: not moved to stage 7. Reason:",
        },
        {
            failing: 7,
            writes: ["add 820", "set 820 8"],
            failure: "moving it to stage 7 failed halfway",
        },
    ])(
        "still says a due item was added when setting stage $failing fails",
        async ({ failing, writes, failure }) => {
            setup([{ gp: 82, ...removed, ...later, isDue: true }]);
            world().failStage.add(failing);
            const out = await t.quick();
            expect(world().bunpro).toEqual(writes);
            expect(texts(out)).toContain(
                "gp82: added back to Bunpro reviews, stage 0,",
            );
            expect(texts(out)).toContain(failure);
        },
    );

    it.each([1, 3])(
        "leaves an item at stage 0 while Anki is (re)learning it (type %i)",
        async (cardType) => {
            setup([{ gp: 83, ...removed, ...later, cardType, queue: 1 }]);
            const out = await t.full();
            expect(out.map((r) => r.kind)).toEqual(["ok"]);
            expect(world().bunpro).toEqual(["add 830"]);
            expect(review(83).streak).toBe(0);
        },
    );

    it("parks a suspended review card, and says so", async () => {
        setup([{ gp: 84, ...removed, ...later, queue: -1 }]);
        const out = await t.full();
        expect(world().bunpro).toEqual(["add 840", "set 840 7"]);
        expect(texts(out)).toContain(
            "Reason: it isn't new in Anki (its card is suspended in Anki).",
        );
    });

    it("gives each item added back its own entry, saying where it is", async () => {
        setup([
            { gp: 85, ...removed, ...later },
            { gp: 86, ...removed, ...later, isDue: true },
        ]);
        const out = await t.full();
        expect(out.map((r) => r.text)).toEqual([
            `gp85: added back to Bunpro reviews, stage 0 → 7, next review ${when(nextOf(85))}. Reason: it isn't new in Anki.`,
            `gp86: added back to Bunpro reviews, stage 0 → 7, next review ${when(nextOf(86))}. Reason: it isn't new in Anki.`,
        ]);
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
            "gp88: not synced. Reason: not found on Bunpro; unbridge it from its page.",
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
            "gp91: not synced. Reason: Bunpro doesn't show the item in its reviews after adding it.",
        );
    });
});

describe("many items in one check", () => {
    const gps = (n: number) => Array.from({ length: n }, (_, i) => 90 + i);

    it("logs one entry for each of 12 items moved, and no summary", async () => {
        const info = vi.spyOn(console, "info").mockImplementation(() => {});
        setup(gps(12).map((gp) => ({ gp, due: DAY0 + 3, next: NOW - H })));
        const out = await t.full();
        const expected = gps(12).map(
            (gp) =>
                `gp${gp}: stage 5 → 7, ${nexts(NOW - H, nextOf(gp))}. Reason: not due in Anki, where its interval is 10 d.`,
        );
        expect(out.map((r) => r.text)).toEqual(expected);
        expect(world().notices.map((n) => n.text)).toEqual(expected);
        expect(world().notices.map((n) => n.stats?.[0]?.item.id)).toEqual(
            gps(12),
        );
        expect(info).not.toHaveBeenCalled();
    });

    it("logs one entry for each item that can't be synced", async () => {
        setup(gps(4).map((gp) => ({ gp, due: DAY0 + 3, next: NOW - H })));
        gps(4).forEach((gp) => world().reviews.delete(gp));
        const out = await t.full();
        expect(out.map((r) => r.text)).toEqual(
            gps(4).map(
                (gp) =>
                    `gp${gp}: not synced. Reason: not found on Bunpro; unbridge it from its page.`,
            ),
        );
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
        "not synced. Reason: Bunpro schedules it with FSRS now; unbridge it from its page.";

    it.each([
        ["due in Anki, not on Bunpro", { isDue: true, next: NOW + D }],
        ["due on Bunpro, not in Anki", { due: DAY0 + 3, next: NOW - H }],
        ["new in Anki", { queue: 0, next: NOW + D }],
        ["removed from reviews", { removed: true, next: null }],
    ])("is only reported when %s", async (_, spec) => {
        setup([{ gp: 500, fsrs: true, ...spec }]);
        expect(texts(await t.full())).toBe(`gp500: ${text}`);
        expect(world().bunpro).toEqual([]);
        expect(world().anki).toEqual([]);
    });

    it("queues nothing for answers given elsewhere", async () => {
        setup([
            { gp: 501, fsrs: true, studied: 12, counts: "10/1", next: NOW },
        ]);
        answeredElsewhere(501, 2, true);
        expect(texts(await t.full())).toBe(`gp501: ${text}`);
        expect(await t.loadAnswers()).toEqual([]);
        expect(world().anki).toEqual([]);
    });

    it("syncs again once the flag is gone, and reports a later switch", async () => {
        setup([{ gp: 502, fsrs: true, isDue: true, next: NOW + D }]);
        expect(texts(await t.quick())).toContain(`gp502: ${text}`);
        expect(texts(await t.quick())).not.toContain("gp502");
        review(502).fsrs = false;
        expect(texts(await t.quick())).toContain("Reason: due in Anki.");
        expect(world().gm.get("syncWarned")).toEqual([]);
        review(502).fsrs = true;
        expect(texts(await t.quick())).toContain(`gp502: ${text}`);
    });

    it("isn't moved if it switched between the check and the move", async () => {
        setup([{ gp: 503, due: DAY0 + 3, next: NOW - H }]);
        atHydrate(2, () => {
            review(503).fsrs = true;
        });
        expect(texts(await t.full())).toContain(
            "gp503: not synced. Reason: Bunpro schedules it with its own FSRS.",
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
            "gp510: not synced. Reason: not found",
        );
        await t.quick();
        expect(world().gm.get("syncWarned")).toEqual(["5100:removed"]);
        expect(texts(await t.syncDue({ full: true }))).not.toContain("gp510");
    });

    it("is dropped by the next check that looks at it, and told again", async () => {
        items();
        const back = { ...review(511) };
        world().reviews.delete(511);
        expect(texts(await t.quick())).toContain(
            "gp511: not synced. Reason: not found",
        );
        expect(texts(await t.quick())).not.toContain("gp511");
        world().reviews.set(511, back);
        await t.quick();
        expect(world().gm.get("syncWarned")).toEqual([]);
        world().reviews.delete(511);
        expect(texts(await t.quick())).toContain(
            "gp511: not synced. Reason: not found",
        );
    });

    it("is dropped by a check of everything once its stub is gone", async () => {
        items();
        world().gm.set("syncWarned", ["9990:removed"]);
        await t.syncDue({ full: true });
        expect(world().gm.get("syncWarned")).toEqual([]);
    });
});
