/** Forwarding: each answer given in this browser reaches its stub once. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
    D,
    DAY0,
    dayStart,
    expectedStage,
    nextOf,
    resetWorld,
    review,
    setup,
    stub,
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
afterEach(() => vi.useRealTimers());

const answers = () => world().anki.filter((a) => a.startsWith("answer"));
const notices = () =>
    world()
        .notices.map((n) => n.text)
        .join(" | ");

/** An item due now in both, 5 answers, no misses. */
const due = (gp: number) => ({
    gp,
    isDue: true,
    studied: 5,
    acc: 100,
    counts: "5/0",
    next: NOW - 1000,
});

describe("forwarding", () => {
    it("sends a correct answer as Good, records the counts and re-parks", async () => {
        setup([due(60)]);
        t.forwardAnswer({ reviewId: 600, correct: true, at: NOW });
        await t.settled();
        expect(answers()).toEqual(["answer 6000 3"]);
        expect(world().anki).toContain(`counts 6001 6/0 ${NOW}`);
        expect(nextOf(60)).toBeGreaterThan(NOW);
        expect(t.loadPending()).toEqual([]);
        const next = new Date(nextOf(60)).toLocaleDateString(undefined, {
            dateStyle: "medium",
        });
        expect(notices()).toBe(
            `gp60: Good → review, 10 d · Bunpro stage ${expectedStage(dayStart(DAY0 + 10))}, next ${next}`,
        );
    });

    it("parks at stage 1, not 0, when Anki wants it again today", async () => {
        setup([{ ...due(92), goodIvl: 0 }]);
        t.forwardAnswer({ reviewId: 920, correct: true, at: NOW });
        await t.settled();
        expect(review(92).streak).toBe(1);
    });

    it("sends a miss as Again and leaves Bunpro's wrap-up alone", async () => {
        setup([due(61)]);
        t.forwardAnswer({ reviewId: 610, correct: false, at: NOW });
        await t.settled();
        expect(answers()).toEqual(["answer 6100 1"]);
        expect(world().anki).toContain(`counts 6101 6/1 ${NOW}`);
        expect(world().bunpro).toEqual([]);
        expect(notices()).toMatch(/^gp61: Again → relearning, next step \S/);
    });

    it("leaves Bunpro alone after Good when Anki's day number is unknown", async () => {
        setup([due(90)]);
        world().dayUnknown = true;
        t.forwardAnswer({ reviewId: 900, correct: true, at: NOW });
        await t.settled();
        expect(answers()).toEqual(["answer 9000 3"]);
        expect(world().bunpro).toEqual([]);
        expect(notices()).toBe("gp90: Good → review, 10 d");
    });

    it("warns when the item leaves Bunpro while it's re-parked", async () => {
        setup([due(91)]);
        world().onHydrate = () => world().reviews.delete(91);
        t.forwardAnswer({ reviewId: 910, correct: true, at: NOW });
        await t.settled();
        expect(answers()).toEqual(["answer 9100 3"]);
        expect(world().bunpro).toEqual([]);
        expect(notices()).toBe(
            "gp91: couldn't move it on Bunpro: Error: Bunpro has no review 910 for this item any more. | gp91: Good → review, 10 d",
        );
    });

    it("records the counts at once, even if Bunpro then fails", async () => {
        setup([due(62)]);
        world().failSet.add(620);
        t.forwardAnswer({ reviewId: 620, correct: true, at: NOW });
        await t.settled();
        expect(world().anki).toEqual([
            "answer 6200 3",
            `counts 6201 6/0 ${NOW}`,
        ]);
        expect(t.loadPending()).toEqual([]);
    });

    it("keeps an answer while Anki is down and sends it once later", async () => {
        setup([due(63)]);
        world().ankiDown = true;
        t.forwardAnswer({ reviewId: 630, correct: true, at: NOW });
        await t.settled();
        expect(t.loadPending()).toHaveLength(1);
        expect(notices()).toContain(
            "Answer not sent to Anki yet: Can't reach AnkiConnect",
        );
        world().ankiDown = false;
        await t.settled();
        expect(answers()).toEqual(["answer 6300 3"]);
        expect(t.loadPending()).toEqual([]);
    });

    it("keeps an answer Anki refuses (card open in its reviewer)", async () => {
        setup([due(64)]);
        world().refuse.add(6400);
        t.forwardAnswer({ reviewId: 640, correct: true, at: NOW });
        await t.settled();
        expect(t.loadPending()).toHaveLength(1);
        expect(notices()).toContain("Will retry");
    });

    it("doesn't resend an answer the stub's counts already record", async () => {
        setup([{ ...due(65), counts: `6/0 ${NOW + 1000}` }]);
        t.savePending([{ reviewId: 650, correct: true, at: NOW }]);
        await t.settled();
        expect(answers()).toEqual([]);
        expect(t.loadPending()).toEqual([]);
    });

    it("drops answers older than a day, with a warning", async () => {
        setup([due(66)]);
        t.savePending([{ reviewId: 660, correct: true, at: NOW - 2 * D }]);
        await t.settled();
        expect(answers()).toEqual([]);
        expect(notices()).toContain("Dropped 1 answer");
    });

    it("skips a buried stub's answer with a warning, and sends the next", async () => {
        setup([due(67), due(68)]);
        stub(67).queue = -3;
        t.forwardAnswer({ reviewId: 670, correct: true, at: NOW });
        t.forwardAnswer({ reviewId: 680, correct: true, at: NOW + 1 });
        await t.settled();
        expect(answers()).toEqual(["answer 6800 3"]);
        expect(notices()).toContain("gp67: the stub is buried in Anki");
    });

    it("waits while signed in to another Bunpro account", async () => {
        setup([due(69)]);
        world().userId = 2;
        t.forwardAnswer({ reviewId: 690, correct: true, at: NOW });
        await t.settled();
        expect(answers()).toEqual([]);
        expect(t.loadPending()).toHaveLength(1);
    });

    it("drops an answer for an item that isn't bridged", async () => {
        setup([]);
        t.forwardAnswer({ reviewId: 12345, correct: true, at: NOW });
        await t.settled();
        expect(t.loadPending()).toEqual([]);
        expect(world().anki).toEqual([]);
    });
});

describe("across tabs", () => {
    it("sends each waiting answer once, in order, when two tabs send at once", async () => {
        setup([1, 2, 3, 4, 5, 6].map((i) => due(70 + i)));
        world().ankiDown = true;
        for (const i of [1, 2, 3, 4, 5])
            t.forwardAnswer({
                reviewId: (70 + i) * 10,
                correct: true,
                at: NOW + i,
            });
        t.forwardAnswer({ reviewId: 760, correct: false, at: NOW + 6 });
        await t.settled();
        world().ankiDown = false;
        const other = await load();
        await Promise.all([t.settled(), other.settled()]);
        expect(answers()).toEqual([
            "answer 7100 3",
            "answer 7200 3",
            "answer 7300 3",
            "answer 7400 3",
            "answer 7500 3",
            "answer 7600 1",
        ]);
    });

    it("carries a lesson's item, so another tab can bridge it", async () => {
        setup([]);
        t.rememberLessons([
            {
                reviewId: 800,
                type: "GrammarPoint",
                id: 80,
                title: "gp80",
                slug: "gp80",
            },
        ]);
        world().ankiDown = true;
        t.forwardAnswer({ reviewId: 800, correct: true, at: NOW });
        await t.settled();
        expect(t.loadPending()[0]?.lesson).toEqual({
            type: "GrammarPoint",
            id: 80,
            title: "gp80",
            slug: "gp80",
            misses: 0,
        });
    });
});

describe("with syncing", () => {
    it("a sync sends waiting answers first, then sees the stub in step", async () => {
        setup([
            {
                ...due(81),
                isDue: false,
                due: DAY0 + 3,
                next: NOW + 3 * D,
                studied: 6,
            },
        ]);
        t.savePending([{ reviewId: 810, correct: true, at: NOW }]);
        await t.full();
        // Bunpro already counted it (6); it went to Anki once, as this browser's answer.
        expect(answers()).toEqual(["answer 8100 3"]);
    });
});
