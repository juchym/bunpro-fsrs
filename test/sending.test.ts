/**
 * An answer reaches Anki once, even when a send is cut short: the reply is
 * lost, the tab closes, or the counts can't be written. A marker in storage
 * and Anki's review log tell how far the send got.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
    D,
    DAY0,
    nextOf,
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
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

const answers = () => world().anki.filter((a) => a.startsWith("answer"));
const notices = () =>
    world()
        .notices.map((n) => n.text)
        .join(" | ");
const marker = (cardId: number) => world().gm.get(`sending:${cardId}`);

/** An item due now in both, 5 answers, no misses. */
const due = (gp: number) => ({
    gp,
    isDue: true,
    studied: 5,
    acc: 100,
    counts: "5/0",
    next: NOW - 1000,
});

/** Anki's review log has a row for the card, taken at `id`. */
const logged = (cardId: number, id: number, ease = 3) =>
    world().reviewLog.push({ cardId, id, ease });

/** What a send left behind: its marker (by default, one Good with its counts). */
const leave = (
    cardId: number,
    sending: Partial<Parameters<typeof t.saveSending>[1]> = {},
) =>
    t.saveSending(cardId, {
        at: NOW,
        grades: [3],
        counts: { studied: 6, misses: 0, forwardedAt: NOW },
        ...sending,
    });

describe("a send that is cut short", () => {
    it("asks Anki nothing extra when a send goes through", async () => {
        setup([due(10)]);
        let asked = false;
        world().before.getReviewsOfCards = () => {
            asked = true;
        };
        t.forwardAnswer({ reviewId: 100, correct: true, at: NOW });
        await t.settled();
        expect(answers()).toEqual(["answer 1000 3"]);
        expect(asked).toBe(false);
        expect(marker(1000)).toBeUndefined();
    });

    it("keeps the marker while the counts are unwritten, and drops it after", async () => {
        setup([due(11)]);
        let seen: unknown;
        world().before.updateNoteFields = () => {
            seen = marker(1100);
        };
        t.forwardAnswer({ reviewId: 110, correct: true, at: NOW });
        await t.settled();
        expect(seen).toEqual({
            v: 1,
            at: NOW,
            grades: [3],
            counts: { studied: 6, misses: 0, forwardedAt: NOW },
            answerKey: `answer:110:${NOW}`,
        });
        expect(marker(1100)).toBeUndefined();
    });

    it("doesn't send again when Anki took the answer but its reply was lost", async () => {
        setup([due(12)]);
        world().lostReplies = 1;
        t.forwardAnswer({ reviewId: 120, correct: true, at: NOW });
        await t.settled(); // the retry
        expect(answers()).toEqual(["answer 1200 3"]);
        expect(world().anki).toContain(`counts 1201 6/0 ${NOW}`);
        expect(t.loadAnswers()).toEqual([]);
        expect(marker(1200)).toBeUndefined();
        // The first try's warning; the retry finds the answer taken, and
        // follows it as a send that went through would.
        expect(world().notices.map((n) => n.kind)).toEqual(["warn", "ok"]);
        expect(notices()).toMatch(
            /^Answer not sent to Anki yet: .* \| gp12: Good → review, 10 d · Bunpro stage /,
        );
        expect(nextOf(12)).toBeGreaterThan(NOW);
    });

    it("sends on the retry when Anki didn't take the answer", async () => {
        setup([due(13)]);
        world().before.answerCards = () => {
            throw new Error("collection is locked");
        };
        t.forwardAnswer({ reviewId: 130, correct: true, at: NOW });
        let before: unknown;
        world().before.getReviewsOfCards = () => {
            before = marker(1300);
        };
        await t.settled(); // the retry
        expect(before).toMatchObject({ grades: [3] });
        expect(answers()).toEqual(["answer 1300 3"]);
        expect(t.loadAnswers()).toEqual([]);
        expect(marker(1300)).toBeUndefined();
    });

    it("doesn't count review-log rows from before the send", async () => {
        setup([due(14)]);
        world().before.answerCards = () => {
            throw new Error("collection is locked");
        };
        logged(1400, NOW - 1);
        t.forwardAnswer({ reviewId: 140, correct: true, at: NOW });
        await t.settled();
        expect(answers()).toEqual(["answer 1400 3"]);
    });

    it("counts a review-log row from the very moment the send began", async () => {
        setup([due(15)]);
        t.saveAnswer({ reviewId: 150, grades: [3], at: NOW });
        leave(1500, { answerKey: `answer:150:${NOW}` });
        logged(1500, NOW);
        await t.settled();
        expect(answers()).toEqual([]);
        expect(t.loadAnswers()).toEqual([]);
    });

    it("finishes a send the closed tab left, for its stored answer: counts written, nothing resent", async () => {
        setup([due(16)]);
        t.saveAnswer({ reviewId: 160, grades: [3], at: NOW });
        leave(1600, { answerKey: `answer:160:${NOW}` });
        logged(1600, NOW + 5);
        await t.settled();
        expect(answers()).toEqual([]);
        expect(world().anki).toContain(`counts 1601 6/0 ${NOW}`);
        expect(t.loadAnswers()).toEqual([]);
        expect(marker(1600)).toBeUndefined();
        expect(notices()).toMatch(/^gp16: Good → review, 10 d/);
        expect(nextOf(16)).toBeGreaterThan(NOW);
    });

    it("warns when a recovered send can't be followed on Bunpro", async () => {
        setup([due(24)]);
        t.saveAnswer({ reviewId: 240, grades: [3], at: NOW });
        leave(2400, { answerKey: `answer:240:${NOW}` });
        logged(2400, NOW);
        world().before["cards.get"] = () => {
            throw new Error("no such card");
        };
        await t.settled();
        expect(world().notices).toEqual([
            {
                kind: "warn",
                text: "gp24: Good sent to Anki, but couldn't follow it on Bunpro: AnkiError: AnkiConnect cards.get: no such card",
            },
        ]);
        expect(answers()).toEqual([]);
    });

    it("deletes the waiting answer as soon as the first of several grades is taken", async () => {
        setup([due(25)]);
        t.saveAnswer({ reviewId: 250, grades: [1, 3], at: NOW });
        let waiting = -1;
        world().before.answerCards = () => {
            world().before.answerCards = () => {
                waiting = t.loadAnswers().length;
                throw new Error("Anki closed");
            };
        };
        await t.settled();
        expect(answers()).toEqual(["answer 2500 1"]);
        expect(waiting).toBe(0);
    });

    it("sends a stored answer after settling another send's marker", async () => {
        setup([due(17)]);
        t.saveAnswer({ reviewId: 170, grades: [3], at: NOW + 1000 });
        leave(1700, {
            at: NOW - 5000,
            counts: { studied: 6, misses: 0, forwardedAt: NOW - 5000 },
            answerKey: `answer:170:${NOW - 5000}`,
        });
        logged(1700, NOW - 4000);
        await t.settled();
        // The old send's counts are the base for this one.
        expect(answers()).toEqual(["answer 1700 3"]);
        expect(world().anki).toContain(`counts 1701 6/0 ${NOW - 5000}`);
        expect(world().anki).toContain(`counts 1701 7/0 ${NOW + 1000}`);
    });

    it("sends the stored answer when the settled marker has no key", async () => {
        setup([due(18)]);
        t.saveAnswer({ reviewId: 180, grades: [3], at: NOW });
        leave(1800, { counts: null });
        logged(1800, NOW);
        await t.settled();
        expect(answers()).toEqual(["answer 1800 3"]);
    });

    it("throws away a marker of a send that took nothing, and sends", async () => {
        setup([due(19)]);
        t.saveAnswer({ reviewId: 190, grades: [3], at: NOW });
        leave(1900, { answerKey: `answer:190:${NOW}` });
        await t.settled();
        expect(answers()).toEqual(["answer 1900 3"]);
        expect(marker(1900)).toBeUndefined();
    });

    it("keeps the answer waiting while Anki can't say how far the send got", async () => {
        setup([due(20)]);
        t.saveAnswer({ reviewId: 200, grades: [3], at: NOW });
        leave(2000, { answerKey: `answer:200:${NOW}` });
        logged(2000, NOW);
        world().before.getReviewsOfCards = () => {
            throw new Error("collection is locked");
        };
        await t.settled();
        expect(answers()).toEqual([]);
        expect(notices()).toBe(
            "Answer not sent to Anki yet: AnkiConnect getReviewsOfCards: collection is locked It will be retried.",
        );
        expect(t.loadAnswers()).toHaveLength(1);
        expect(marker(2000)).toBeDefined();
        await t.settled(); // the hook was for one request
        expect(t.loadAnswers()).toEqual([]);
        expect(answers()).toEqual([]);
    });

    it("keeps the answer waiting while the counts of a taken send can't be written", async () => {
        setup([due(21)]);
        t.saveAnswer({ reviewId: 210, grades: [3], at: NOW });
        leave(2100, { answerKey: `answer:210:${NOW}` });
        logged(2100, NOW);
        world().before.updateNoteFields = () => {
            throw new Error("note is open in the editor");
        };
        await t.settled();
        expect(t.loadAnswers()).toHaveLength(1);
        expect(marker(2100)).toBeDefined();
        await t.settled();
        expect(t.loadAnswers()).toEqual([]);
        expect(answers()).toEqual([]);
        expect(world().anki).toContain(`counts 2101 6/0 ${NOW}`);
    });

    it("leaves a newer script's stub alone, marker and all", async () => {
        setup([
            {
                ...due(22),
                rawCounts: '{"v":2,"times_studied":5,"misses":0}',
            },
        ]);
        leave(2200);
        logged(2200, NOW);
        const out = await t.full();
        expect(answers()).toEqual([]);
        expect(world().anki).toEqual([]);
        expect(marker(2200)).toBeDefined();
        expect(texts(out)).toContain("gp22");
    });
});

describe("a send to a stub without recorded counts", () => {
    it("sends and settles with nothing to write", async () => {
        setup([{ ...due(23), counts: null }]);
        t.forwardAnswer({ reviewId: 230, correct: true, at: NOW });
        await t.settled();
        expect(world().anki).toEqual(["answer 2300 3"]);
        expect(marker(2300)).toBeUndefined();
    });
});

describe("a send whose counts weren't written", () => {
    it("is settled by the next sync before it takes Bunpro's higher count for another device's answers", async () => {
        setup([due(30)]);
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        world().before.updateNoteFields = () => {
            throw new Error("note is open in the editor");
        };
        t.forwardAnswer({ reviewId: 300, correct: true, at: NOW });
        await t.settled();
        expect(warn).toHaveBeenCalled();
        expect(marker(3000)).toBeDefined();
        expect(t.loadAnswers()).toEqual([]);
        // Bunpro recorded the answer too.
        review(30).studied = 6;
        await t.full();
        expect(answers()).toEqual(["answer 3000 3"]);
        expect(world().anki).toContain(`counts 3001 6/0 ${NOW}`);
        expect(marker(3000)).toBeUndefined();
    });

    it("is settled by a sync after the tab closed between Anki's answer and the stored one's deletion", async () => {
        setup([due(31)]);
        leave(3100);
        logged(3100, NOW);
        review(31).studied = 6;
        await t.full();
        expect(answers()).toEqual([]);
        expect(world().anki).toContain(`counts 3101 6/0 ${NOW}`);
        expect(marker(3100)).toBeUndefined();
    });

    it("is settled even when the marker is more than a day old", async () => {
        setup([due(32)]);
        leave(3200, {
            at: NOW - 3 * D,
            counts: { studied: 6, misses: 0, forwardedAt: NOW - 3 * D },
        });
        logged(3200, NOW - 3 * D + 1);
        review(32).studied = 6;
        await t.full();
        expect(answers()).toEqual([]);
        expect(world().anki).toContain(`counts 3201 6/0 ${NOW - 3 * D}`);
    });

    it("reports a sync that can't read the review log, and settles it later", async () => {
        setup([due(33)]);
        leave(3300);
        logged(3300, NOW);
        world().before.getReviewsOfCards = () => {
            throw new Error("collection is locked");
        };
        review(33).studied = 6;
        const out = await t.full();
        expect(texts(out)).toContain(
            "gp33 (AnkiConnect getReviewsOfCards: collection is locked)",
        );
        expect(answers()).toEqual([]);
        await t.full();
        expect(answers()).toEqual([]);
        expect(marker(3300)).toBeUndefined();
    });
});

describe("a send of several answers", () => {
    it("sends what Anki hadn't taken of a miss, then writes the counts", async () => {
        // A miss found by syncing: Again, then Good for its wrap-up.
        setup([
            {
                gp: 40,
                studied: 11,
                acc: 81,
                counts: "10/1",
                due: DAY0 + 3,
                next: NOW + 3 * D,
            },
        ]);
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        world().before.answerCards = () => {
            world().before.answerCards = () => {
                throw new Error("Anki closed");
            };
        };
        world().before.updateNoteFields = () => {
            throw new Error("note is open in the editor");
        };
        await t.full();
        expect(warn).toHaveBeenCalled();
        expect(answers()).toEqual(["answer 4000 1"]);
        expect(marker(4000)).toMatchObject({ grades: [1, 3] });
        await t.full();
        expect(answers()).toEqual(["answer 4000 1", "answer 4000 3"]);
        expect(world().anki).toContain("counts 4001 11/2");
        expect(marker(4000)).toBeUndefined();
    });

    it("stops at an answer Anki refuses, and still records the counts", async () => {
        setup([due(41)]);
        leave(4100, {
            grades: [1, 3],
            counts: { studied: 7, misses: 1 },
        });
        logged(4100, NOW, 1);
        world().refuse.add(4100);
        review(41).studied = 7;
        await t.full();
        expect(answers()).toEqual([]);
        expect(world().anki).toContain("counts 4101 7/1");
        expect(marker(4100)).toBeUndefined();
    });

    it("counts at most the grades of the send, even with more rows in the log", async () => {
        setup([due(42)]);
        leave(4200);
        logged(4200, NOW);
        logged(4200, NOW + 1, 1);
        review(42).studied = 6;
        await t.full();
        expect(answers()).toEqual([]);
        expect(marker(4200)).toBeUndefined();
    });
});

describe("a new lesson", () => {
    const lesson = (gp: number) => ({
        type: "GrammarPoint" as const,
        id: gp,
        title: `gp${gp}`,
        slug: `gp${gp}`,
        misses: 0,
    });
    const newLesson = (gp: number) => {
        t.saveAutoBridge({ GrammarPoint: true, Vocab: false });
        setup([
            { gp, streak: 1, studied: 1, acc: 100, next: NOW + 4 * 3600e3 },
        ]);
        world().stubs.clear();
    };

    it("leaves no marker once bridged", async () => {
        newLesson(50);
        t.saveAnswer({
            reviewId: 500,
            grades: [3],
            at: NOW,
            lesson: lesson(50),
        });
        await t.settled();
        expect(answers()).toEqual(["answer 5000 1", "answer 5000 3"]);
        expect(marker(5000)).toBeUndefined();
        expect(t.loadAnswers()).toEqual([]);
    });

    it("writes the marker before the first grade, with the stored answer's key", async () => {
        newLesson(51);
        let during: unknown;
        world().before.answerCards = () => {
            during = marker(5100);
        };
        t.saveAnswer({
            reviewId: 510,
            grades: [3],
            at: NOW,
            lesson: lesson(51),
        });
        await t.settled();
        expect(during).toEqual({
            v: 1,
            at: NOW,
            grades: [1, 3],
            counts: null,
            answerKey: `answer:510:${NOW}`,
        });
    });

    it("marks a lesson send that isn't for a stored answer without a key", async () => {
        newLesson(54);
        let during: unknown;
        world().before.answerCards = () => {
            during = marker(5400);
        };
        await t.handleAnswer(
            { kind: "answer", reviewId: 540, grades: [3], lesson: lesson(54) },
            null,
            () => {},
        );
        expect(during).toEqual({ v: 1, at: NOW, grades: [1, 3], counts: null });
        expect(marker(5400)).toBeUndefined();
    });

    it("deletes the waiting answer once the first lesson grade is taken", async () => {
        newLesson(55);
        t.saveAnswer({
            reviewId: 550,
            grades: [3],
            at: NOW,
            lesson: lesson(55),
        });
        let waiting = -1;
        world().before.answerCards = () => {
            world().before.answerCards = () => {
                waiting = t.loadAnswers().length;
                throw new Error("Anki closed");
            };
        };
        await t.settled();
        expect(answers()).toEqual(["answer 5500 1"]);
        expect(waiting).toBe(0);
    });

    it("doesn't send the lesson's grades again when the retry finds the new stub", async () => {
        setup([due(52)]);
        t.saveAnswer({
            reviewId: 520,
            grades: [3],
            at: NOW,
            lesson: lesson(52),
        });
        // The tab closed with both grades taken, before the answer was deleted.
        leave(5200, {
            grades: [1, 3],
            counts: null,
            answerKey: `answer:520:${NOW}`,
        });
        logged(5200, NOW);
        logged(5200, NOW + 1);
        await t.settled();
        expect(answers()).toEqual([]);
        expect(t.loadAnswers()).toEqual([]);
        expect(marker(5200)).toBeUndefined();
    });

    it("sends the grades not taken yet when a lesson's first reply was lost", async () => {
        newLesson(53);
        world().lostReplies = 1;
        t.saveAnswer({
            reviewId: 530,
            grades: [3],
            at: NOW,
            lesson: lesson(53),
        });
        await t.settled();
        expect(notices()).toMatch(/couldn't bridge the new lesson/);
        expect(answers()).toEqual(["answer 5300 1"]);
        // Syncing finishes it: the write-up's Again was taken.
        await t.full();
        expect(answers()).toEqual(["answer 5300 1", "answer 5300 3"]);
        expect(marker(5300)).toBeUndefined();
        expect(stub(53).counts).toContain('"times_studied":1');
    });
});
