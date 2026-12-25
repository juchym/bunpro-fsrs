/** New lessons: bridged automatically after their lesson answer, if switched on. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
    nextOf,
    resetWorld,
    review,
    setup,
    stub,
    world,
    atReadAfterAnswer,
} from "./fakes/world";
import { load } from "./load";

import { when } from "@/util";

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
        expect(world().notices.map((n) => n.kind)).toEqual(Array(6).fill("ok"));
        expect(await t.loadAnswers()).toEqual([]);
        // 10 d: stage 7 (12 d) is the lowest of at least 10 d.
        const stage = 7;
        const told = world().notices.map((n) => n.text);
        expect(told).toEqual([
            "gp95: bridged at stage 1, new in Anki. Reason: lesson done on Bunpro.",
            expect.stringMatching(
                /^gp95: Again sent to Anki → \w+, next step .*\. Reason: read the lesson\.$/,
            ),
            ...Array<unknown>(2).fill(
                expect.stringMatching(
                    /^gp95: Again sent to Anki → relearning, next step .*\. Reason: Missed in the lesson quiz\.$/,
                ),
            ),
            "gp95: Good sent to Anki → review, 10 d. Reason: finished the lesson on Bunpro.",
            `gp95: stage 1 → ${stage}, next review ${when(NOW + 4 * 3600e3)} → ${when(nextOf(95))}. Reason: its Anki interval is 10 d.`,
        ]);
        expect(review(95).streak).toBe(stage);
        // Read once to make the stub and count the answers, once to move.
        expect(world().hydrated).toEqual([95, 95]);
        // Only the last answer moved the Bunpro item.
        expect(world().bunpro).toEqual([`set 950 ${stage}`]);
    });

    it("leaves Bunpro's wrap-up alone after a missed lesson answer", async () => {
        newLesson(96);
        await answer(96, false);
        expect(answers()).toEqual(["answer 9600 1", "answer 9600 1"]);
        expect(world().bunpro).toEqual([]);
        expect(world().notices.map((n) => n.text)).toEqual([
            "gp96: bridged at stage 1, new in Anki. Reason: lesson done on Bunpro.",
            expect.stringMatching(
                /^gp96: Again sent to Anki → .*Reason: read the lesson\.$/,
            ),
            expect.stringMatching(
                /^gp96: Again sent to Anki → relearning, next step .*Reason: Missed in the lesson quiz\.$/,
            ),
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
                stats: expect.any(Array) as unknown,
                text: "gp530: not bridged. Reason: Bunpro schedules it with its own FSRS.",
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
        expect(world().notices.map((n) => n.text)).toEqual([
            "gp100: bridged at stage 1, new in Anki. Reason: lesson done on Bunpro.",
            expect.stringMatching(
                /^gp100: Again sent to Anki → .*Reason: read the lesson\.$/,
            ),
            "gp100: Good not sent to Anki yet. Reason: Anki refused it (card open in Anki's reviewer?); it will be retried.",
        ]);
        expect((await t.loadAnswers()).map((a) => a.grade)).toEqual([3]);
        world().answersLeft = Infinity;
        await t.settled();
        expect(answers()).toEqual(["answer 10000 1", "answer 10000 3"]);
        expect(await t.loadAnswers()).toEqual([]);
    });

    it("answers a new stub whose card couldn't be read back", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        newLesson(103);
        // The first read of its card: after the addNote, before the answers.
        world().before.addNote = () => {
            world().before.cardsInfo = () => {
                throw new Error("busy");
            };
        };
        await answer(103, true);
        expect(answers()).toEqual(["answer 10300 1", "answer 10300 3"]);
    });

    it("warns when the new stub can't be followed on Bunpro", async () => {
        newLesson(102);
        // Fails the card read after each answer: the write-up's and the last.
        const fail = () => {
            atReadAfterAnswer(fail);
            throw new Error("no such card");
        };
        atReadAfterAnswer(fail);
        await answer(102, true);
        expect(world().notices.map((n) => n.kind)).toEqual([
            "ok",
            "error",
            "error",
        ]);
        expect(world().notices.map((n) => n.text)).toEqual([
            "gp102: bridged at stage 1, new in Anki. Reason: lesson done on Bunpro.",
            "gp102: Again sent to Anki → ? (couldn't read the card: AnkiConnect cards.get: no such card). Reason: read the lesson.",
            "gp102: Good sent to Anki → ? (couldn't read the card: AnkiConnect cards.get: no such card). Reason: finished the lesson on Bunpro.",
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
            "gp101: not bridged. Reason: AnkiConnect addNote: collection is locked; bridge it from its page.",
        );
    });
});

describe("a lesson of an item that already has a stub", () => {
    /** 銀行's case: the card reset in Anki, the item removed from reviews, then learned again. */
    function resetStub(gp: number, extra: { fsrs?: boolean } = {}) {
        setup([
            {
                gp,
                streak: 1,
                studied: 1,
                acc: 100,
                next: NOW + 4 * 3600e3,
                queue: 0,
                counts: "0/0",
                ...extra,
            },
        ]);
    }

    const counts = () => world().anki.filter((a) => a.startsWith("counts"));
    const told = () => world().notices.map((n) => n.text);

    it("sends a quiz miss and the lesson, records Bunpro's counts and stays in step", async () => {
        resetStub(110);
        await answer(110, true, 1);
        expect(answers()).toEqual([
            "answer 11000 1",
            "answer 11000 1",
            "answer 11000 3",
        ]);
        expect(counts()).toEqual(Array(3).fill("counts 11001 1/0"));
        expect(told()).toEqual([
            expect.stringMatching(
                /^gp110: Again sent to Anki → .*Reason: read the lesson\.$/,
            ),
            expect.stringMatching(
                /^gp110: Again sent to Anki → .*Reason: Missed in the lesson quiz\.$/,
            ),
            "gp110: Good sent to Anki → review, 10 d. Reason: finished the lesson on Bunpro.",
            expect.stringMatching(
                /^gp110: stage 1 → 7, .* Reason: its Anki interval is 10 d\.$/,
            ),
        ]);
        expect([...world().stubs.keys()]).toEqual([11000]);
        // One read for the lesson's counts, one to move the item.
        expect(world().hydrated).toEqual([110, 110]);
        const written = world().anki.length;
        const moved = [...world().bunpro];
        await t.full();
        expect(world().anki.length).toBe(written);
        expect(world().bunpro).toEqual(moved);
    });

    it("works with the auto-bridge switch off", async () => {
        resetStub(111);
        t.saveAutoBridge({ GrammarPoint: false, Vocab: false });
        await answer(111, true);
        expect(answers()).toEqual(["answer 11100 1", "answer 11100 3"]);
        expect(counts()).toEqual(Array(2).fill("counts 11101 1/0"));
        expect(told()[0]).toMatch(
            /^gp111: Again sent to Anki → .*Reason: read the lesson\.$/,
        );
    });

    it("sends the answers of an item Bunpro schedules with its own FSRS", async () => {
        resetStub(112, { fsrs: true });
        await answer(112, true);
        expect(answers()).toEqual(["answer 11200 1", "answer 11200 3"]);
        expect(counts()).toEqual(Array(2).fill("counts 11201 1/0"));
        expect(notices()).not.toContain("not bridged");
        expect(world().bunpro).toEqual([]);
    });

    it.each([
        [
            "can't be read",
            () => world().failPaths.set("/reviews/hydrate_reviewables", 500),
        ],
        ["isn't found", () => world().reviews.clear()],
        ["has another review id", () => (review(113).id = 1)],
        ["is of a stub that names no item", () => (stub(113).type = "Kanji")],
    ])(
        "counts one answer and no miss when the review %s",
        async (_, break_) => {
            resetStub(113);
            break_();
            await answer(113, true, 1);
            expect(answers()).toEqual([
                "answer 11300 1",
                "answer 11300 1",
                "answer 11300 3",
            ]);
            expect(counts()).toEqual([
                "counts 11301 0/0",
                "counts 11301 0/0",
                "counts 11301 1/0",
            ]);
            expect(await t.loadAnswers()).toEqual([]);
        },
    );

    it("reads Bunpro's counts again for answers sent in a later flush", async () => {
        resetStub(114);
        world().answersLeft = 1;
        await answer(114, true, 1);
        expect(answers()).toEqual(["answer 11400 1"]);
        world().answersLeft = Infinity;
        await t.settled();
        expect(answers()).toEqual([
            "answer 11400 1",
            "answer 11400 1",
            "answer 11400 3",
        ]);
        expect(counts()).toEqual(Array(3).fill("counts 11401 1/0"));
        // Each answer says where it's from, in whichever flush it went.
        expect(told()).toContainEqual(
            expect.stringMatching(/Reason: Missed in the lesson quiz\.$/),
        );
        expect(notices()).not.toContain("lesson done on Bunpro");
    });

    it("counts no miss in a later flush that can't read the review", async () => {
        resetStub(115);
        world().failPaths.set("/reviews/hydrate_reviewables", 500);
        world().answersLeft = 1;
        await answer(115, true);
        world().answersLeft = Infinity;
        await t.settled();
        expect(counts()).toEqual(["counts 11501 0/0", "counts 11501 1/0"]);
    });

    it("doesn't count the lesson twice when only a later flush can't read the review", async () => {
        resetStub(117);
        world().answersLeft = 1;
        await answer(117, true);
        vi.spyOn(console, "warn").mockImplementation(() => {});
        world().failPaths.set("/reviews/hydrate_reviewables", 500);
        world().answersLeft = Infinity;
        await t.settled();
        expect(answers()).toEqual(["answer 11700 1", "answer 11700 3"]);
        expect(counts()).toEqual(Array(2).fill("counts 11701 1/0"));
    });

    it("records Bunpro's counts though the stub is suspended, so syncing sends nothing", async () => {
        resetStub(116);
        stub(116).queue = -1;
        await answer(116, true);
        expect(answers()).toEqual([]);
        expect(counts()).toEqual(Array(2).fill("counts 11601 1/0"));
        expect(await t.loadAnswers()).toEqual([]);
    });
});
