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
    countedByBunpro,
    atReadAfterAnswer,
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
const marker = (cardId: number) => t.loadSending(cardId);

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
        grade: 3,
        counts: { studied: 6, misses: 0 },
        ...sending,
    });

describe("a send that is cut short", () => {
    it("asks Anki only for the open misses when a send goes through", async () => {
        setup([due(10)]);
        let asked = 0;
        world().before.getReviewsOfCards = () => {
            asked++;
        };
        t.forwardAnswer({ reviewId: 100, correct: true, at: NOW, token: "t" });
        await t.settled();
        expect(answers()).toEqual(["answer 1000 3"]);
        expect(asked).toBe(1);
        expect(await marker(1000)).toBeNull();
    });

    it("keeps the marker while the counts are unwritten, and drops it after", async () => {
        setup([due(11)]);
        // Asked as Anki is, so it reads what is stored at that moment.
        let seen: ReturnType<typeof marker> | undefined;
        world().before.updateNoteFields = () => {
            seen = marker(1100);
        };
        t.forwardAnswer({ reviewId: 110, correct: true, at: NOW, token: "t" });
        await t.settled();
        expect(await seen).toEqual({
            at: NOW,
            grade: 3,
            counts: { studied: 6, misses: 0 },
            answerKey: `answer:110:${NOW}`,
        });
        expect(await marker(1100)).toBeNull();
    });

    it("doesn't send again when Anki took the answer but its reply was lost", async () => {
        setup([due(12)]);
        world().lostReplies = 1;
        t.forwardAnswer({ reviewId: 120, correct: true, at: NOW, token: "t" });
        await t.settled(); // the retry
        expect(answers()).toEqual(["answer 1200 3"]);
        expect(world().anki).toContain(`counts 1201 6/0`);
        expect(await t.loadAnswers()).toEqual([]);
        expect(await marker(1200)).toBeNull();
        // The first try's warning; the retry finds the answer taken, and
        // follows it as a send that went through would.
        expect(world().notices.map((n) => n.kind)).toEqual([
            "error",
            "ok",
            "ok",
        ]);
        expect(notices()).toMatch(
            /^Answer not sent to Anki yet: .* \| gp12: Good sent to Anki → review, 10 d\. Reason: answered Correct on Bunpro\. \| gp12: stage /,
        );
        expect(nextOf(12)).toBeGreaterThan(NOW);
    });

    it("sends on the retry when Anki didn't take the answer", async () => {
        setup([due(13)]);
        world().before.answerCards = () => {
            throw new Error("collection is locked");
        };
        t.forwardAnswer({ reviewId: 130, correct: true, at: NOW, token: "t" });
        // Every lookup of the log, with the marker as it is at that moment
        // (a hook runs once, so it sets itself again).
        const seen: ReturnType<typeof marker>[] = [];
        const look = () => {
            seen.push(marker(1300));
            world().before.getReviewsOfCards = look;
        };
        world().before.getReviewsOfCards = look;
        await t.settled(); // the retry
        expect(await Promise.all(seen)).toContainEqual(
            expect.objectContaining({ grade: 3 }),
        );
        expect(answers()).toEqual(["answer 1300 3"]);
        expect(await t.loadAnswers()).toEqual([]);
        expect(await marker(1300)).toBeNull();
    });

    it("doesn't count review-log rows from before the send", async () => {
        setup([due(14)]);
        world().before.answerCards = () => {
            throw new Error("collection is locked");
        };
        logged(1400, NOW - 1);
        t.forwardAnswer({ reviewId: 140, correct: true, at: NOW, token: "t" });
        await t.settled();
        expect(answers()).toEqual(["answer 1400 3"]);
    });

    it("counts a review-log row from the very moment the send began", async () => {
        setup([due(15)]);
        await t.saveAnswer({ reviewId: 150, grade: 3, at: NOW });
        await leave(1500, { answerKey: `answer:150:${NOW}` });
        logged(1500, NOW);
        await t.settled();
        expect(answers()).toEqual([]);
        expect(await t.loadAnswers()).toEqual([]);
    });

    it("finishes a send the closed tab left, for its stored answer: counts written, nothing resent", async () => {
        setup([due(16)]);
        await t.saveAnswer({ reviewId: 160, grade: 3, at: NOW });
        await leave(1600, { answerKey: `answer:160:${NOW}` });
        logged(1600, NOW + 5);
        await t.settled();
        expect(answers()).toEqual([]);
        expect(world().anki).toContain(`counts 1601 6/0`);
        expect(await t.loadAnswers()).toEqual([]);
        expect(await marker(1600)).toBeNull();
        expect(notices()).toMatch(/^gp16: Good sent to Anki → review, 10 d\./);
        expect(nextOf(16)).toBeGreaterThan(NOW);
    });

    it("warns when a recovered send can't be followed on Bunpro", async () => {
        setup([due(24)]);
        await t.saveAnswer({ reviewId: 240, grade: 3, at: NOW });
        await leave(2400, { answerKey: `answer:240:${NOW}` });
        logged(2400, NOW);
        world().before["cards.get"] = () => {
            throw new Error("no such card");
        };
        await t.settled();
        expect(world().notices).toEqual([
            {
                kind: "error",
                stats: expect.any(Array) as unknown,
                text: "gp24: Good sent to Anki → ? (couldn't read the card: AnkiConnect cards.get: no such card). Reason: answered Correct on Bunpro.",
            },
        ]);
        expect(answers()).toEqual([]);
    });

    it("tells a recovered Good that closed a miss as a passed wrap-up", async () => {
        setup([due(26)]);
        logged(2600, NOW - D, 1);
        await t.saveAnswer({ reviewId: 260, grade: 3, at: NOW });
        await leave(2600, { answerKey: `answer:260:${NOW}` });
        logged(2600, NOW);
        await t.settled();
        expect(answers()).toEqual([]);
        expect(notices()).toMatch(
            /^gp26: Good sent to Anki → review, 10 d\. Reason: passed its wrap-up on Bunpro\./,
        );
    });

    it("tells a passed wrap-up when the card can't be read after it", async () => {
        setup([due(27)]);
        logged(2700, NOW - D, 1);
        atReadAfterAnswer(() => {
            throw new Error("no such card");
        });
        t.forwardAnswer({ reviewId: 270, correct: true, at: NOW, token: "t" });
        await t.settled();
        expect(answers()).toEqual(["answer 2700 3"]);
        expect(notices()).toMatch(
            /^gp27: Good sent to Anki → \? .* Reason: passed its wrap-up on Bunpro\.$/,
        );
    });

    it("doesn't move an item on a miss that leaves its card in review", async () => {
        setup([due(28)]);
        // As Anki does for a preset without relearning steps.
        const inReview = () => {
            if (answers().length > 0)
                Object.assign(stub(28), {
                    queue: 2,
                    cardType: 2,
                    due: DAY0 + 3,
                });
            // A hook runs once, and the card is read before the answer too.
            world().before["cards.get"] = inReview;
        };
        world().before["cards.get"] = inReview;
        t.forwardAnswer({ reviewId: 280, correct: false, at: NOW, token: "t" });
        await t.settled();
        expect(answers()).toEqual(["answer 2800 1"]);
        expect(notices()).toMatch(/^gp28: Again sent to Anki → review, /);
        expect(world().bunpro).toEqual([]);
    });

    it("deletes the waiting answer as soon as Anki has taken it", async () => {
        setup([due(25)]);
        await t.saveAnswer({ reviewId: 250, grade: 1, at: NOW });
        let waiting: ReturnType<typeof t.loadAnswers> | undefined;
        world().before.updateNoteFields = () => {
            waiting = t.loadAnswers();
        };
        await t.settled();
        expect(answers()).toEqual(["answer 2500 1"]);
        expect(await waiting).toHaveLength(0);
    });

    it("sends a stored answer after settling another send's marker", async () => {
        setup([due(17)]);
        await t.saveAnswer({ reviewId: 170, grade: 3, at: NOW + 1000 });
        await leave(1700, {
            at: NOW - 5000,
            counts: { studied: 6, misses: 0 },
            answerKey: `answer:170:${NOW - 5000}`,
        });
        logged(1700, NOW - 4000);
        countedByBunpro(170); // the old send's answer
        await t.settled();
        // The old send's counts are the base for this one.
        expect(answers()).toEqual(["answer 1700 3"]);
        expect(world().anki).toContain(`counts 1701 6/0`);
        expect(world().anki).toContain(`counts 1701 7/0`);
    });

    it("sends the stored answer when the settled marker has no key", async () => {
        setup([due(18)]);
        await t.saveAnswer({ reviewId: 180, grade: 3, at: NOW });
        await leave(1800, { counts: null });
        logged(1800, NOW);
        await t.settled();
        expect(answers()).toEqual(["answer 1800 3"]);
    });

    it("throws away a marker of a send that took nothing, and sends", async () => {
        setup([due(19)]);
        await t.saveAnswer({ reviewId: 190, grade: 3, at: NOW });
        await leave(1900, { answerKey: `answer:190:${NOW}` });
        await t.settled();
        expect(answers()).toEqual(["answer 1900 3"]);
        expect(await marker(1900)).toBeNull();
    });

    it("keeps the answer waiting while Anki can't say how far the send got", async () => {
        setup([due(20)]);
        await t.saveAnswer({ reviewId: 200, grade: 3, at: NOW });
        await leave(2000, { answerKey: `answer:200:${NOW}` });
        logged(2000, NOW);
        world().before.getReviewsOfCards = () => {
            throw new Error("collection is locked");
        };
        await t.settled();
        expect(answers()).toEqual([]);
        expect(notices()).toBe(
            "Answer not sent to Anki yet: AnkiConnect getReviewsOfCards: collection is locked It will be retried.",
        );
        expect(await t.loadAnswers()).toHaveLength(1);
        expect(await marker(2000)).not.toBeNull();
        await t.settled(); // the hook was for one request
        expect(await t.loadAnswers()).toEqual([]);
        expect(answers()).toEqual([]);
    });

    it("keeps the answer waiting while the counts of a taken send can't be written", async () => {
        setup([due(21)]);
        await t.saveAnswer({ reviewId: 210, grade: 3, at: NOW });
        await leave(2100, { answerKey: `answer:210:${NOW}` });
        logged(2100, NOW);
        world().before.updateNoteFields = () => {
            throw new Error("note is open in the editor");
        };
        await t.settled();
        expect(await t.loadAnswers()).toHaveLength(1);
        expect(await marker(2100)).not.toBeNull();
        await t.settled();
        expect(await t.loadAnswers()).toEqual([]);
        expect(answers()).toEqual([]);
        expect(world().anki).toContain(`counts 2101 6/0`);
    });

    it("leaves a newer script's stub alone, marker and all", async () => {
        setup([
            {
                ...due(22),
                rawCounts: '{"v":2,"times_studied":5,"misses":0}',
            },
        ]);
        await leave(2200);
        logged(2200, NOW);
        const out = await t.full();
        expect(answers()).toEqual([]);
        expect(world().anki).toEqual([]);
        expect(await marker(2200)).not.toBeNull();
        expect(texts(out)).toContain("gp22");
    });
});

describe("a send to a stub without recorded counts", () => {
    it("sends and settles with nothing to write", async () => {
        setup([{ ...due(23), counts: null }]);
        t.forwardAnswer({ reviewId: 230, correct: true, at: NOW, token: "t" });
        await t.settled();
        expect(world().anki).toEqual(["answer 2300 3"]);
        expect(await marker(2300)).toBeNull();
    });
});

describe("a send whose counts weren't written", () => {
    it("is settled by the next sync before it takes Bunpro's higher count for another device's answers", async () => {
        setup([due(30)]);
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        world().before.updateNoteFields = () => {
            throw new Error("note is open in the editor");
        };
        t.forwardAnswer({ reviewId: 300, correct: true, at: NOW, token: "t" });
        await t.settled();
        expect(warn).toHaveBeenCalled();
        expect(await marker(3000)).not.toBeNull();
        expect(await t.loadAnswers()).toEqual([]);
        // Bunpro recorded the answer too.
        review(30).studied = 6;
        await t.full();
        expect(answers()).toEqual(["answer 3000 3"]);
        expect(world().anki).toContain(`counts 3001 6/0`);
        expect(await marker(3000)).toBeNull();
    });

    it("is settled by a sync after the tab closed between Anki's answer and the stored one's deletion", async () => {
        setup([due(31)]);
        await leave(3100);
        logged(3100, NOW);
        review(31).studied = 6;
        await t.full();
        expect(answers()).toEqual([]);
        expect(world().anki).toContain(`counts 3101 6/0`);
        expect(await marker(3100)).toBeNull();
    });

    it("is settled even when the marker is more than a day old", async () => {
        setup([due(32)]);
        await leave(3200, {
            at: NOW - 3 * D,
            counts: { studied: 6, misses: 0 },
        });
        logged(3200, NOW - 3 * D + 1);
        review(32).studied = 6;
        await t.full();
        expect(answers()).toEqual([]);
        expect(world().anki).toContain(`counts 3201 6/0`);
    });

    it("reports a sync that can't read the review log, and settles it later", async () => {
        setup([due(33)]);
        await leave(3300);
        logged(3300, NOW);
        world().before.getReviewsOfCards = () => {
            throw new Error("collection is locked");
        };
        review(33).studied = 6;
        const out = await t.full();
        expect(texts(out)).toContain(
            "gp33: not synced. Reason: AnkiConnect getReviewsOfCards: collection is locked.",
        );
        expect(answers()).toEqual([]);
        await t.full();
        expect(answers()).toEqual([]);
        expect(await marker(3300)).toBeNull();
    });
});

describe("a miss found elsewhere", () => {
    it("finishes a cut-short send before the next answer, then writes the counts", async () => {
        // Again, then Good for its wrap-up, queued by syncing.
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
        world().before.updateNoteFields = () => {
            world().before.updateNoteFields = () => {};
            throw new Error("note is open in the editor");
        };
        await t.full();
        expect(warn).toHaveBeenCalled();
        // The marker's counts first (the Again was taken), then the Good's.
        expect(answers()).toEqual(["answer 4000 1", "answer 4000 3"]);
        expect(world().anki.filter((a) => a.startsWith("counts"))).toEqual([
            `counts 4001 11/2`,
            `counts 4001 11/2`,
        ]);
        expect(await marker(4000)).toBeNull();
    });

    it("takes more rows in the review log than the one answer as that answer", async () => {
        setup([due(42)]);
        await leave(4200);
        logged(4200, NOW);
        logged(4200, NOW + 1, 1);
        review(42).studied = 6;
        await t.full();
        expect(answers()).toEqual([]);
        expect(await marker(4200)).toBeNull();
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

    /** The lesson answer with the answers it stands for, as capture queues them. */
    const queue = async (gp: number) => {
        for (const a of t.lessonAnswers(gp * 10, lesson(gp), true, NOW))
            await t.saveAnswer(a);
    };

    it("leaves no marker once bridged", async () => {
        newLesson(50);
        await queue(50);
        await t.settled();
        expect(answers()).toEqual(["answer 5000 1", "answer 5000 3"]);
        expect(await marker(5000)).toBeNull();
        expect(await t.loadAnswers()).toEqual([]);
    });

    it("writes the marker before each grade, with the stored answer's key", async () => {
        newLesson(51);
        const during: ReturnType<typeof marker>[] = [];
        const peek = () => {
            during.push(marker(5100));
            world().before.answerCards = peek;
        };
        world().before.answerCards = peek;
        await queue(51);
        await t.settled();
        // Bunpro's counts at the lesson's creation, as the stub was made from them.
        expect(await Promise.all(during)).toEqual([
            {
                at: NOW,
                grade: 1,
                counts: { studied: 1, misses: 0 },
                answerKey: `answer:510:${NOW - 1}`,
            },
            {
                at: NOW,
                grade: 3,
                counts: { studied: 1, misses: 0 },
                answerKey: `answer:510:${NOW}`,
            },
        ]);
    });

    it("deletes each waiting answer once Anki has taken it", async () => {
        newLesson(55);
        await queue(55);
        let waiting: ReturnType<typeof t.loadAnswers> | undefined;
        world().before.answerCards = () => {
            world().before.answerCards = () => {
                waiting = t.loadAnswers();
                throw new Error("Anki closed");
            };
        };
        await t.settled();
        expect(answers()).toEqual(["answer 5500 1"]);
        expect(await waiting).toHaveLength(1);
    });

    it("doesn't send the lesson's first answer again when the retry finds it taken", async () => {
        setup([due(52)]);
        await queue(52);
        // The tab closed with it taken, before the answer was deleted.
        await leave(5200, {
            at: NOW - 1,
            grade: 1,
            counts: null,
            answerKey: `answer:520:${NOW - 1}`,
        });
        logged(5200, NOW - 1);
        await t.settled();
        expect(answers()).toEqual(["answer 5200 3"]);
        expect(await t.loadAnswers()).toEqual([]);
        expect(await marker(5200)).toBeNull();
    });

    it("sends the lesson's answers not taken yet when the first reply was lost", async () => {
        newLesson(53);
        world().lostReplies = 1;
        await queue(53);
        await t.settled();
        expect(notices()).toMatch(/ \| Answer not sent to Anki yet: /);
        expect(answers()).toEqual(["answer 5300 1"]);
        // Syncing finishes it: the write-up's Again was taken.
        await t.full();
        expect(answers()).toEqual(["answer 5300 1", "answer 5300 3"]);
        expect(await marker(5300)).toBeNull();
        expect(await t.loadAnswers()).toEqual([]);
        expect(stub(53).counts).toContain('"times_studied":1');
    });
});
