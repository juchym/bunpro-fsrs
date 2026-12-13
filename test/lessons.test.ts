/** New lessons: bridged automatically after their lesson answer, if switched on. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
    DAY0,
    dayStart,
    expectedStage,
    resetWorld,
    review,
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
    t.saveAutoBridge({ GrammarPoint: true, Vocab: false });
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

const answers = () => world().anki.filter((a) => a.startsWith("answer"));
const notices = () =>
    world()
        .notices.map((n) => n.text)
        .join(" | ");

/** A new lesson on Bunpro (stage 1, answered once), with no stub yet. */
function newLesson(gp: number) {
    setup([{ gp, streak: 1, studied: 1, acc: 100, next: NOW + 4 * 3600e3 }]);
    world().stubs.clear();
}

/** The lesson answer, as the capturing tab saved it. */
function answer(
    gp: number,
    correct: boolean,
    misses = 0,
    type: "GrammarPoint" | "Vocab" = "GrammarPoint",
) {
    t.savePending([
        {
            reviewId: gp * 10,
            correct,
            at: NOW,
            lesson: { type, id: gp, title: `gp${gp}`, slug: `gp${gp}`, misses },
        },
    ]);
    return t.settled();
}

describe("lesson quizzes", () => {
    it("remembers reviewable items, and gives each up once", () => {
        t.rememberLessons([
            {
                reviewId: 10,
                type: "GrammarPoint",
                id: 1,
                title: "a",
                slug: "a",
            },
            { reviewId: 20, type: "Kanji", id: 2, title: "b", slug: "b" },
        ]);
        expect(t.takeLesson(10)).toEqual({
            type: "GrammarPoint",
            id: 1,
            title: "a",
            slug: "a",
            misses: 0,
        });
        expect(t.takeLesson(10)).toBeUndefined();
        expect(t.takeLesson(20)).toBeUndefined();
    });

    it("carries a remembered lesson with its answer", () => {
        t.rememberLessons([
            {
                reviewId: 10,
                type: "GrammarPoint",
                id: 1,
                title: "a",
                slug: "a",
            },
        ]);
        world().ankiDown = true; // so the answer stays waiting
        t.forwardAnswer({ reviewId: 10, correct: true, at: NOW });
        expect(t.loadPending().at(0)?.lesson?.title).toBe("a");
    });
});

describe("bridging a new lesson", () => {
    it("adds a stub, answers the write-up, misses and lesson, then parks it", async () => {
        newLesson(95);
        await answer(95, true, 1);
        expect(world().anki.at(0)).toBe("add 9501");
        expect(answers()).toEqual([
            "answer 9500 1",
            "answer 9500 1",
            "answer 9500 3",
        ]);
        const stage = expectedStage(dayStart(DAY0 + 10));
        expect(review(95).streak).toBe(stage);
        expect(notices()).toMatch(
            new RegExp(
                `^gp95: new lesson bridged, Again \\(write-up\\) → Again ×1 \\(misses\\) → Good → review, 10 d · Bunpro stage ${stage}, next `,
            ),
        );
    });

    it("leaves Bunpro's wrap-up alone after a missed lesson answer", async () => {
        newLesson(96);
        await answer(96, false);
        expect(answers()).toEqual(["answer 9600 1", "answer 9600 1"]);
        expect(world().bunpro).toEqual([]);
        expect(notices()).toMatch(
            /^gp96: new lesson bridged, Again \(write-up\) → Again → relearning, next step /,
        );
    });

    it("does nothing for a type that isn't switched on", async () => {
        newLesson(97);
        await answer(97, true, 0, "Vocab");
        expect(world().anki).toEqual([]);
        expect(notices()).toBe("");
    });

    it("does nothing for a review Bunpro doesn't show as this one", async () => {
        newLesson(98);
        review(98).id = 1;
        await answer(98, true);
        expect(world().anki).toEqual([]);
    });

    it("leaves an item that already has a stub (another tab bridged it)", async () => {
        setup([{ gp: 99, next: NOW + 4 * 3600e3 }]);
        // Its stub still follows an older review.
        const stub = world().stubs.get(9900);
        if (stub) stub.reviewId = 1;
        await answer(99, true);
        expect(world().anki).toEqual([]);
    });

    it("warns when Anki refuses one of the answers", async () => {
        newLesson(100);
        world().answersLeft = 1;
        await answer(100, true);
        expect(answers()).toEqual(["answer 10000 1"]);
        expect(notices()).toBe(
            "gp100: bridged as a new card, but Anki refused the lesson's Good.",
        );
    });

    it("warns, and leaves it to its page, when bridging fails", async () => {
        newLesson(101);
        world().before.addNote = () => {
            throw new Error("collection is locked");
        };
        await answer(101, true);
        expect(world().anki).toEqual([]);
        expect(notices()).toBe(
            "gp101: couldn't bridge the new lesson (AnkiError: AnkiConnect addNote: collection is locked). Bridge it from its page.",
        );
    });
});
