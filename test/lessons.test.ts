/** New lessons: bridged automatically after their lesson answer, if switched on. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetWorld, review, setup, world } from "./fakes/world";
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

/** The lesson answer with the answers it stands for, as the capturing tab saved them. */
async function answer(
    gp: number,
    correct: boolean,
    misses = 0,
    type: "GrammarPoint" | "Vocab" = "GrammarPoint",
) {
    const lesson = { type, id: gp, title: `gp${gp}`, slug: `gp${gp}`, misses };
    for (const a of t.lessonAnswers(gp * 10, lesson, correct, NOW))
        await t.saveAnswer(a);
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

    it("carries a remembered lesson with its answer", async () => {
        t.rememberLessons([
            {
                reviewId: 10,
                type: "GrammarPoint",
                id: 1,
                title: "a",
                slug: "a",
            },
        ]);
        world().ankiDown = true; // so the answers stay waiting
        t.forwardAnswer({ reviewId: 10, correct: true, at: NOW, token: "t" });
        await t.settled();
        // The write-up's Again, then the answer Bunpro recorded; the first
        // carries the lesson.
        expect(
            (await t.loadAnswers()).map((a) => [
                a.grade,
                a.at,
                a.lesson?.title,
            ]),
        ).toEqual([
            [1, NOW - 1, "a"],
            [3, NOW, undefined],
        ]);
    });

    it("stands for a write-up, each quiz miss, then the answer, just before its time", () => {
        const lesson = {
            type: "Vocab" as const,
            id: 1,
            title: "a",
            slug: "a",
            misses: 2,
        };
        expect(t.lessonAnswers(10, lesson, false, NOW)).toEqual([
            { reviewId: 10, grade: 1, at: NOW - 3, lesson },
            { reviewId: 10, grade: 1, at: NOW - 2, fromLesson: true },
            { reviewId: 10, grade: 1, at: NOW - 1, fromLesson: true },
            { reviewId: 10, grade: 1, at: NOW, fromLesson: true },
        ]);
        expect(
            t
                .lessonAnswers(10, { ...lesson, misses: 0 }, true, NOW)
                .map((a) => a.grade),
        ).toEqual([1, 3]);
    });
});

describe("bridging a new lesson", () => {
    // Anki takes the write-up's Again, then refuses: the retry has no lesson to go by.
    it("sends the lesson's Good on a retry, though Bunpro counts one answer for the lesson", async () => {
        newLesson(94);
        world().answersLeft = 1;
        await answer(94, true);
        expect(answers()).toEqual(["answer 9400 1"]);
        world().answersLeft = Infinity;
        await t.settled();
        expect(answers()).toEqual(["answer 9400 1", "answer 9400 3"]);
    });

    it("adds a stub, answers the write-up, misses and lesson, then parks it", async () => {
        newLesson(95);
        await answer(95, true, 2);
        expect(world().anki.at(0)).toBe("add 9501");
        expect(answers()).toEqual([
            "answer 9500 1",
            "answer 9500 1",
            "answer 9500 1",
            "answer 9500 3",
        ]);
        // Bunpro's counts, exact each time (the write-up and the misses aren't
        // Bunpro answers); the stub is followed once, after the last answer.
        expect(world().anki.filter((a) => a.startsWith("counts"))).toEqual(
            Array(4).fill("counts 9501 1/0"),
        );
        expect(world().notices.map((n) => n.kind)).toEqual([
            "ok",
            "ok",
            "ok",
            "ok",
            "ok",
        ]);
        expect(await t.loadAnswers()).toEqual([]);
        // 10 d: stage 7 (12 d) is the lowest of at least 10 d.
        const stage = 7;
        const told = world().notices.map((n) => n.text);
        expect(told).toEqual([
            "gp95: new lesson bridged.",
            expect.stringMatching(
                /^gp95: Again \(write-up\) → \w+, next step /,
            ),
            expect.stringMatching(
                /^gp95: Again \(miss\) → relearning, next step /,
            ),
            expect.stringMatching(
                /^gp95: Again \(miss\) → relearning, next step /,
            ),
            `gp95: Good → review, 10 d · Bunpro stage ${stage}`,
        ]);
        expect(review(95).streak).toBe(stage);
        // Only the last answer moved the Bunpro item.
        expect(world().bunpro).toEqual([`set 950 ${stage}`]);
    });

    it("leaves Bunpro's wrap-up alone after a missed lesson answer", async () => {
        newLesson(96);
        await answer(96, false);
        expect(answers()).toEqual(["answer 9600 1", "answer 9600 1"]);
        expect(world().bunpro).toEqual([]);
        expect(world().notices.map((n) => n.text)).toEqual([
            "gp96: new lesson bridged.",
            expect.stringMatching(/^gp96: Again \(write-up\) → /),
            expect.stringMatching(/^gp96: Again → relearning, next step /),
        ]);
    });

    it("does nothing for a type that isn't switched on", async () => {
        newLesson(97);
        await answer(97, true, 1, "Vocab");
        expect(world().anki).toEqual([]);
        expect(notices()).toBe("");
        // All its answers are dropped, as they find no stub.
        expect(await t.loadAnswers()).toEqual([]);
    });

    it("does nothing for a review Bunpro doesn't show as this one", async () => {
        newLesson(98);
        review(98).id = 1;
        await answer(98, true);
        expect(world().anki).toEqual([]);
    });

    it("says once why a lesson scheduled by Bunpro's FSRS isn't bridged", async () => {
        newLesson(530);
        review(530).fsrs = true;
        await answer(530, true, 2);
        expect(world().anki).toEqual([]);
        expect(world().notices).toEqual([
            {
                kind: "ok",
                text: "gp530: not bridged, because Bunpro schedules it with its own FSRS.",
            },
        ]);
        expect(await t.loadAnswers()).toEqual([]);
    });

    it("says nothing of FSRS for an item that already has a stub", async () => {
        setup([{ gp: 531, fsrs: true, next: NOW + 4 * 3600e3 }]);
        const stub = world().stubs.get(53100);
        if (stub) stub.reviewId = 1;
        await answer(531, true);
        expect(world().anki).toEqual([]);
        expect(notices()).toBe("");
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
        // The rest waits, and goes after the write-up when Anki takes it.
        // The write-up's notice is told now, as the run ends; its source isn't, for the run isn't done.
        expect(world().notices.map((n) => n.text)).toEqual([
            "gp100: Anki refused Good (card open in Anki's reviewer?). Will retry.",
            expect.stringMatching(/^gp100: Again \(write-up\) → /),
        ]);
        expect((await t.loadAnswers()).map((a) => a.grade)).toEqual([3]);
        world().answersLeft = Infinity;
        await t.settled();
        expect(answers()).toEqual(["answer 10000 1", "answer 10000 3"]);
        expect(await t.loadAnswers()).toEqual([]);
    });

    it("warns when the new stub can't be followed on Bunpro", async () => {
        newLesson(102);
        // Fails the write-up's read and the last answer's (the first and third
        // reads of a card; a hook runs once, so it arms itself again).
        let reads = 0;
        const fail = () => {
            reads++;
            world().before["cards.get"] = fail;
            if (reads === 1 || reads === 3) throw new Error("no such card");
            return undefined;
        };
        world().before["cards.get"] = fail;
        await answer(102, true);
        expect(world().notices.map((n) => n.kind)).toEqual([
            "ok",
            "error",
            "error",
        ]);
        expect(world().notices.map((n) => n.text)).toEqual([
            "gp102: new lesson bridged.",
            "gp102: Again (write-up) sent to Anki, but couldn't read the card: AnkiError: AnkiConnect cards.get: no such card",
            "gp102: Good sent to Anki, but couldn't follow it on Bunpro: AnkiError: AnkiConnect cards.get: no such card",
        ]);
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
