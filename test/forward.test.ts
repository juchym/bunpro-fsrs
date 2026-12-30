/** Forwarding: each answer given in this browser reaches its stub once. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { IDBObjectStore } from "fake-indexeddb";

import {
    atHydrate,
    countedByBunpro,
    D,
    DAY0,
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

/** An item due now in both, 5 answers, no misses. */
const due = (gp: number) => ({
    gp,
    isDue: true,
    studied: 5,
    acc: 100,
    counts: "5/0",
    next: NOW - 1000,
});

/** The entry of a correct answer given here, to a card in review. */
const goodEntry = (gp: number, days = 10) =>
    `gp${gp}: Good sent to Anki → review, ${days} d. Reason: answered Correct on Bunpro.`;

/** The entry of the move that follows it, from stage 5 and due since a second ago. */
const followed = (gp: number, stage: number, days = 10) =>
    `gp${gp}: stage 5 → ${stage}, next review ${when(NOW - 1000)} → ${when(nextOf(gp))}. Reason: not due in Anki, where its interval is ${days} d.`;

describe("forwarding", () => {
    it("sends a correct answer as Good, records the counts and re-parks", async () => {
        setup([due(60)]);
        t.forwardAnswer({ reviewId: 600, correct: true, at: NOW, token: "t" });
        await t.settled();
        expect(answers()).toEqual(["answer 6000 3"]);
        expect(world().anki).toContain(`counts 6001 6/0`);
        expect(nextOf(60)).toBeGreaterThan(NOW);
        expect(await t.loadAnswers()).toEqual([]);
        expect(notices()).toBe(`${goodEntry(60)} | ${followed(60, 7)}`);
    });

    it("records when Anki last took an answer, for the status indicator", async () => {
        const { getStatus } = await import("@/status");
        setup([due(60), due(64)]);
        world().refuse.add(6400);
        t.forwardAnswer({ reviewId: 640, correct: true, at: NOW, token: "t" });
        await t.settled();
        expect(getStatus().syncedAt).toBeNull();
        t.forwardAnswer({ reviewId: 600, correct: true, at: NOW, token: "u" });
        await t.settled();
        expect(getStatus().syncedAt).toBe(NOW);
    });

    it("parks a review card at the stage of its interval, whenever Anki wants it", async () => {
        setup([due(93)]);
        // Anki's interval grows to 40 d while its due day stays 10 d out.
        world().before["cards.get"] = () => {
            stub(93).goodIvl = 40;
        };
        t.forwardAnswer({ reviewId: 930, correct: true, at: NOW, token: "t" });
        await t.settled();
        // Stage 9 (48 d) is the lowest of at least 40 d.
        expect(review(93).streak).toBe(9);
        expect(notices()).toBe(`${goodEntry(93, 40)} | ${followed(93, 9, 40)}`);
    });

    it.each([
        ["later", 8],
        ["earlier", 7],
    ] as const)(
        "parks a 13 d interval under %s at stage %i",
        async (rule, stage) => {
            setup([due(94)]);
            t.stageRule.save(rule);
            world().before["cards.get"] = () => {
                stub(94).goodIvl = 13;
            };
            t.forwardAnswer({
                reviewId: 940,
                correct: true,
                at: NOW,
                token: "t",
            });
            await t.settled();
            expect(review(94).streak).toBe(stage);
            expect(notices()).toBe(
                `${goodEntry(94, 13)} | ${followed(94, stage, 13)}`,
            );
        },
    );

    describe("a Bunpro item already at the stage of its interval", () => {
        // 10 d: stage 7 (12 d).
        const answer = async (gp: number, next: number | null) => {
            setup([{ ...due(gp), streak: 7, next }]);
            t.forwardAnswer({
                reviewId: gp * 10,
                correct: true,
                at: NOW,
                token: "t",
            });
            await t.settled();
        };

        it("isn't written to while Bunpro has it in the future", async () => {
            await answer(95, NOW + 1000);
            expect(world().bunpro).toEqual([]);
            // Nothing changed on Bunpro: the answer's entry alone.
            expect(notices()).toBe(goodEntry(95));
        });

        it("is lowered and raised when Bunpro gives no date", async () => {
            await answer(96, null);
            expect(world().bunpro).toEqual(["set 960 6", "set 960 7"]);
        });

        it("is lowered and raised when Bunpro releases it this very moment", async () => {
            await answer(97, NOW);
            expect(world().bunpro).toEqual(["set 970 6", "set 970 7"]);
        });
    });

    it("moves nothing when Bunpro can't give the interval modifier", async () => {
        setup([due(98)]);
        world().failPaths.set("/user", 500);
        t.forwardAnswer({ reviewId: 980, correct: true, at: NOW, token: "t" });
        await t.settled();
        expect(world().bunpro).toEqual([]);
        expect(notices()).toMatch(
            /^gp98: Good sent to Anki → review, 10 d\. [^|]* \| gp98: not synced\. Reason: .*500\.$/,
        );
    });

    it("leaves a (re)learning step alone on Bunpro, whatever the interval", async () => {
        setup([due(94)]);
        atReadAfterAnswer(() => {
            const s = stub(94);
            s.queue = 1;
            s.due = Math.floor(NOW / 1000) + 3600;
            s.goodIvl = 30;
        });
        t.forwardAnswer({ reviewId: 940, correct: true, at: NOW, token: "t" });
        await t.settled();
        expect(world().bunpro).toEqual([]);
        expect(notices()).toMatch(
            /^gp94: Good sent to Anki → relearning, next step [^|]+\. Reason: answered Correct on Bunpro\.$/,
        );
    });

    it("parks at stage 1, not 0, when Anki wants it again today", async () => {
        setup([{ ...due(92), goodIvl: 0 }]);
        t.forwardAnswer({ reviewId: 920, correct: true, at: NOW, token: "t" });
        await t.settled();
        expect(review(92).streak).toBe(1);
    });

    it("sends a miss as Again and leaves Bunpro's wrap-up alone", async () => {
        setup([due(61)]);
        t.forwardAnswer({ reviewId: 610, correct: false, at: NOW, token: "t" });
        await t.settled();
        expect(answers()).toEqual(["answer 6100 1"]);
        // Bunpro counts nothing for a miss until its wrap-up is passed.
        expect(world().anki).toContain(`counts 6101 5/0`);
        expect(world().bunpro).toEqual([]);
        expect(notices()).toMatch(
            /^gp61: Again sent to Anki → relearning, next step [^|]+\. Reason: Missed on Bunpro\.$/,
        );
    });

    const counts = (cardId: number) =>
        world()
            .anki.filter((a) => a.startsWith(`counts ${cardId + 1} `))
            .at(-1);

    it("counts a Good after Agains as one answer and one miss, however many Agains", async () => {
        setup([due(62)]);
        [false, false, true].forEach((correct, i) =>
            t.forwardAnswer({
                reviewId: 620,
                correct,
                at: NOW + i,
                token: "t",
            }),
        );
        await t.settled();
        expect(answers()).toEqual([
            "answer 6200 1",
            "answer 6200 1",
            "answer 6200 3",
        ]);
        expect(counts(6200)).toBe("counts 6201 6/1");
    });

    // 10 d: stage 7. How far Bunpro lowers a missed item is the user's SRS
    // strictness, so it may be below that stage or above it.
    it.each([
        ["raised", 4, ["set 650 7"]],
        ["lowered", 9, ["set 650 6", "set 650 7"]],
    ] as const)(
        "after a wrap-up, an item is %s to its interval's stage (from %i)",
        async (_, streak, writes) => {
            setup([{ ...due(65), streak, next: NOW + 5 * D }]);
            [false, true].forEach((correct, i) =>
                t.forwardAnswer({
                    reviewId: 650,
                    correct,
                    at: NOW + i,
                    token: "t",
                }),
            );
            await t.settled();
            expect(answers()).toEqual(["answer 6500 1", "answer 6500 3"]);
            expect(world().bunpro).toEqual(writes);
            expect(review(65).streak).toBe(7);
        },
    );

    it("counts a Good with no Agains before it as one answer, no miss", async () => {
        setup([due(63)]);
        // Agains of an attempt Bunpro closed: a Good ended it.
        world().reviewLog.push(
            { cardId: 6300, id: 1, ease: 1 },
            { cardId: 6300, id: 2, ease: 3 },
        );
        t.forwardAnswer({ reviewId: 630, correct: true, at: NOW, token: "t" });
        await t.settled();
        expect(counts(6300)).toBe("counts 6301 6/0");
    });

    it("leaves the counts of a stub without any alone", async () => {
        setup([{ ...due(64), counts: null }]);
        t.forwardAnswer({ reviewId: 640, correct: true, at: NOW, token: "t" });
        await t.settled();
        expect(answers()).toEqual(["answer 6400 3"]);
        expect(world().anki.filter((a) => a.startsWith("counts"))).toEqual([]);
    });

    it("parks after Good though Anki's day number is unknown", async () => {
        setup([due(90)]);
        world().oldAnkiConnect = true;
        world().dayUnknown = true;
        t.forwardAnswer({ reviewId: 900, correct: true, at: NOW, token: "t" });
        await t.settled();
        expect(answers()).toEqual(["answer 9000 3"]);
        expect(world().bunpro).toEqual(["set 900 7"]);
        expect(notices()).toBe(`${goodEntry(90)} | ${followed(90, 7)}`);
    });

    it("warns when the item leaves Bunpro while it's re-parked", async () => {
        setup([due(91)]);
        world().onHydrate = () => world().reviews.delete(91);
        t.forwardAnswer({ reviewId: 910, correct: true, at: NOW, token: "t" });
        await t.settled();
        expect(answers()).toEqual(["answer 9100 3"]);
        expect(world().bunpro).toEqual([]);
        expect(notices()).toBe(
            `${goodEntry(91)} | gp91: not moved to stage 7. Reason: Bunpro has no review 910 for this item any more.`,
        );
    });

    it("records the counts at once, even if Bunpro then fails", async () => {
        setup([due(62)]);
        world().failSet.add(620);
        t.forwardAnswer({ reviewId: 620, correct: true, at: NOW, token: "t" });
        await t.settled();
        expect(world().anki).toEqual(["answer 6200 3", `counts 6201 6/0`]);
        expect(await t.loadAnswers()).toEqual([]);
    });

    it("keeps an answer while Anki is down and sends it once later", async () => {
        setup([due(63)]);
        world().ankiDown = true;
        t.forwardAnswer({ reviewId: 630, correct: true, at: NOW, token: "t" });
        await t.settled();
        expect(await t.loadAnswers()).toHaveLength(1);
        expect(notices()).toContain(
            "Answer not sent to Anki yet: Can't reach AnkiConnect",
        );
        world().ankiDown = false;
        await t.settled();
        expect(answers()).toEqual(["answer 6300 3"]);
        expect(await t.loadAnswers()).toEqual([]);
    });

    it("tells Anki is down once across flushes, and again if it fails after coming back", async () => {
        setup([due(63), due(65)]);
        const told = () => notices().match(/Answer not sent/g)?.length ?? 0;
        world().ankiDown = true;
        t.forwardAnswer({ reviewId: 630, correct: true, at: NOW, token: "t" });
        await t.settled();
        await t.settled();
        await t.settled();
        expect(told()).toBe(1);
        world().ankiDown = false;
        await t.settled();
        expect(await t.loadAnswers()).toEqual([]);
        world().ankiDown = true;
        t.forwardAnswer({ reviewId: 650, correct: true, at: NOW, token: "t" });
        await t.settled();
        expect(told()).toBe(2);
    });

    it("tells a refused answer once however often it is retried, then each other answer", async () => {
        setup([due(64), due(66)]);
        const told = () => notices().match(/Anki refused/g)?.length ?? 0;
        world().refuse.add(6400);
        t.forwardAnswer({ reviewId: 640, correct: true, at: NOW, token: "t" });
        await t.settled();
        await t.settled();
        await t.settled();
        expect(told()).toBe(1);
        world().refuse.add(6600);
        t.forwardAnswer({ reviewId: 660, correct: true, at: NOW, token: "t" });
        await t.settled();
        expect(told()).toBe(2);
        world().refuse.delete(6400);
        await t.settled();
        world().refuse.add(6400);
        t.forwardAnswer({ reviewId: 640, correct: false, at: NOW, token: "t" });
        await t.settled();
        expect(told()).toBe(3);
    });

    it("keeps an answer Anki refuses (card open in its reviewer)", async () => {
        setup([due(64)]);
        world().refuse.add(6400);
        t.forwardAnswer({ reviewId: 640, correct: true, at: NOW, token: "t" });
        await t.settled();
        expect(await t.loadAnswers()).toHaveLength(1);
        expect(notices()).toBe(
            "gp64: Good not sent to Anki yet. Reason: Anki refused it (card open in Anki's reviewer?); it will be retried.",
        );
    });

    it("sends an answer given elsewhere earlier than one sent from this browser", async () => {
        setup([due(65)]);
        t.forwardAnswer({ reviewId: 650, correct: true, at: NOW, token: "t" });
        await t.settled();
        // Bunpro's history only tells the hour, so it can sort before the browser's answer.
        await t.saveAnswer({ reviewId: 650, grade: 3, at: NOW - 25 * 60000 });
        await t.settled();
        expect(answers()).toEqual(["answer 6500 3", "answer 6500 3"]);
        expect(await t.loadAnswers()).toEqual([]);
    });

    it("names the grade in what it says about a refused or blocked answer", async () => {
        setup([due(74), due(75)]);
        world().refuse.add(7400);
        stub(75).queue = -3;
        for (const correct of [false, true]) {
            t.forwardAnswer({ reviewId: 740, correct, at: NOW, token: "t" });
            await t.settled();
            const grade = correct ? "Good" : "Again";
            expect(notices()).toContain(
                `gp74: ${grade} not sent to Anki yet. Reason: Anki refused it`,
            );
            world().notices.length = 0;
            await t.clearAnswers(); // the refused one would wait ahead of the next
            t.forwardAnswer({
                reviewId: 750,
                correct,
                at: NOW + 1,
                token: "t",
            });
            await t.settled();
            expect(notices()).toBe(
                `gp75: ${grade} not sent to Anki. Reason: its card is buried; unbury it to keep it in step.`,
            );
            world().notices.length = 0;
            await t.clearAnswers();
        }
    });

    it("keeps an answer for a stub whose state a newer script wrote, and warns", async () => {
        setup([{ ...due(80), rawCounts: '{"v":2,"times_studied":5}' }]);
        t.forwardAnswer({ reviewId: 800, correct: true, at: NOW, token: "t" });
        await t.settled();
        expect(answers()).toEqual([]);
        expect(world().anki).toEqual([]);
        expect(await t.loadAnswers()).toHaveLength(1);
        expect(notices()).toContain(
            "gp80: Good not sent to Anki yet. Reason: its stub was written by a newer version of this script; update the script.",
        );
        expect(stub(80).counts).toBe('{"v":2,"times_studied":5}');
        // It isn't dropped, however long it waits; and it's told only once.
        vi.setSystemTime(NOW + 2 * D);
        await t.settled();
        expect(await t.loadAnswers()).toHaveLength(1);
        expect(notices().match(/newer version/g)).toHaveLength(1);
        expect(notices()).not.toContain("Dropped");
    });

    it("sends an answer two days old, with no warning", async () => {
        setup([due(66)]);
        await t.saveAnswer({ reviewId: 660, grade: 3, at: NOW - 2 * D });
        await t.settled();
        expect(answers()).toEqual(["answer 6600 3"]);
        expect(notices()).not.toContain("Dropped");
    });

    it("doesn't let a stub written by a newer script hold up other reviews", async () => {
        setup([
            { ...due(81), rawCounts: '{"v":2,"times_studied":5}' },
            due(82),
        ]);
        await t.saveAnswer({ reviewId: 810, grade: 3, at: NOW });
        await t.saveAnswer({ reviewId: 820, grade: 3, at: NOW + 1 });
        await t.settled();
        expect(answers()).toEqual(["answer 8200 3"]);
        expect(await t.loadAnswers()).toEqual([
            expect.objectContaining({ reviewId: 810 }),
        ]);
    });

    it("doesn't let a refused answer hold up other reviews", async () => {
        setup([due(83), due(84)]);
        world().refuse.add(8300);
        await t.saveAnswer({ reviewId: 830, grade: 3, at: NOW });
        await t.saveAnswer({ reviewId: 840, grade: 3, at: NOW + 1 });
        await t.settled();
        expect(answers()).toEqual(["answer 8400 3"]);
        expect(await t.loadAnswers()).toEqual([
            expect.objectContaining({ reviewId: 830 }),
        ]);
    });

    it("keeps a held review's later answers behind its first, and sends them in order once it clears", async () => {
        setup([due(85), due(86)]);
        world().refuse.add(8500);
        await t.saveAnswer({ reviewId: 850, grade: 1, at: NOW });
        await t.saveAnswer({ reviewId: 860, grade: 3, at: NOW + 1 });
        await t.saveAnswer({ reviewId: 850, grade: 3, at: NOW + 2 });
        await t.settled();
        expect(answers()).toEqual(["answer 8600 3"]);
        expect(await t.loadAnswers()).toHaveLength(2);
        expect(
            notices().match(/gp85: Again not sent to Anki yet/g),
        ).toHaveLength(1);
        world().notices.length = 0;
        world().refuse.delete(8500);
        await t.settled();
        expect(answers()).toEqual([
            "answer 8600 3",
            "answer 8500 1",
            "answer 8500 3",
        ]);
        expect(await t.loadAnswers()).toEqual([]);
        expect(
            world()
                .notices.filter((n) => n.text.startsWith("gp85:"))
                .map((n) => n.text.split(" → ")[0]),
        ).toEqual([
            "gp85: Again sent to Anki",
            // The review's last answer is followed on Bunpro.
            "gp85: Good sent to Anki",
            expect.stringMatching(/^gp85: stage 5$/),
        ]);
    });

    it("tells the answers Anki took when a run is cut off, without following it on Bunpro", async () => {
        setup([due(87)]);
        world().answersLeft = 1;
        await t.saveAnswer({ reviewId: 870, grade: 1, at: NOW });
        await t.saveAnswer({ reviewId: 870, grade: 3, at: NOW + 1 });
        await t.saveAnswer({ reviewId: 870, grade: 3, at: NOW + 2 });
        await t.settled();
        expect(answers()).toEqual(["answer 8700 1"]);
        expect(world().notices.map((n) => n.text)).toEqual([
            expect.stringMatching(
                /^gp87: Again sent to Anki → relearning, next step /,
            ),
            "gp87: Good not sent to Anki yet. Reason: Anki refused it (card open in Anki's reviewer?); it will be retried.",
        ]);
        expect(world().bunpro).toEqual([]);
        // The rest goes next time, and that run's last answer is followed.
        world().notices.length = 0;
        world().answersLeft = Infinity;
        await t.settled();
        expect(answers()).toHaveLength(3);
        expect(world().notices.map((n) => n.text)).toEqual([
            // Anki holds the miss's Again, so the first Good closes it.
            "gp87: Good sent to Anki → review, 10 d. Reason: passed its wrap-up on Bunpro.",
            goodEntry(87),
            expect.stringMatching(/^gp87: stage 5 → 7, /),
        ]);
        expect(world().bunpro).toHaveLength(1);
    });

    it("skips a buried stub's answer with a warning, and sends the next", async () => {
        setup([due(67), due(68)]);
        stub(67).queue = -3;
        t.forwardAnswer({ reviewId: 670, correct: true, at: NOW, token: "t" });
        t.forwardAnswer({
            reviewId: 680,
            correct: true,
            at: NOW + 1,
            token: "t",
        });
        await t.settled();
        expect(answers()).toEqual(["answer 6800 3"]);
        expect(notices()).toContain(
            "gp67: Good not sent to Anki. Reason: its card is buried; unbury it to keep it in step.",
        );
    });

    const warnings = () => world().notices.filter((n) => n.kind === "warn");
    const written = () => world().anki.filter((a) => a.startsWith("counts"));
    const good = (gp: number) =>
        t.forwardAnswer({
            reviewId: gp * 10,
            correct: true,
            at: NOW,
            token: "t",
        });

    it.each([
        ["suspended", -1],
        ["buried", -3],
    ])(
        "records Bunpro's count of a %s stub's answer, so syncing doesn't find it",
        async (_, queue) => {
            setup([due(67)]);
            stub(67).queue = queue;
            good(67);
            await t.settled();
            expect(written()).toEqual(["counts 6701 6/0"]);
            await t.full();
            await t.full();
            expect(warnings()).toHaveLength(1);
            expect(answers()).toEqual([]);
            expect(nextOf(67)).toBeGreaterThan(NOW);
        },
    );

    it("records a blocked stub's miss with its wrap-up", async () => {
        setup([due(67)]);
        stub(67).queue = -1;
        t.forwardAnswer({ reviewId: 670, correct: false, at: NOW, token: "t" });
        await t.settled();
        // Bunpro hasn't counted it yet.
        expect(written()).toEqual([]);
        // Its accuracy once it has: 5 of 6.
        review(67).acc = 83;
        good(67);
        await t.settled();
        expect(written()).toEqual(["counts 6701 6/1"]);
        await t.full();
        expect(warnings()).toHaveLength(2);
        expect(answers()).toEqual([]);
    });

    it("leaves a blocked stub's count to syncing when another answer is uncounted", async () => {
        setup([due(67)]);
        stub(67).queue = -1;
        countedByBunpro(670);
        good(67);
        await t.settled();
        expect(written()).toEqual([]);
        await t.full();
        expect(warnings()).toHaveLength(2);
        expect(written()).toEqual(["counts 6701 7/0"]);
    });

    it("leaves an answer given elsewhere to syncing when a blocked stub's miss is dropped", async () => {
        setup([due(67)]);
        stub(67).queue = -1;
        // Bunpro is one ahead by the other answer: it doesn't count the miss yet.
        countedByBunpro(670);
        t.forwardAnswer({ reviewId: 670, correct: false, at: NOW, token: "t" });
        await t.settled();
        expect(written()).toEqual([]);
        expect(warnings()).toHaveLength(1);
    });

    it.each([
        ["has fewer answers than the stub", "9/0"],
        ["has nothing to compare with", null],
    ])(
        "writes no counts for a blocked stub's answer when Bunpro %s",
        async (_, counts) => {
            setup([{ ...due(67), counts }]);
            stub(67).queue = -1;
            good(67);
            await t.settled();
            expect(written()).toEqual([]);
            expect(warnings()).toHaveLength(1);
        },
    );

    it("still warns and drops a blocked stub's answer when Bunpro can't be read", async () => {
        setup([due(67)]);
        stub(67).queue = -1;
        world().failPaths.set("/reviews/hydrate_reviewables", 500);
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        good(67);
        await t.settled();
        expect(world().notices.map((n) => n.kind)).toEqual(["warn"]);
        expect(written()).toEqual([]);
        expect(await t.loadAnswers()).toEqual([]);
        expect(warn).toHaveBeenCalledWith(
            "[bunpro-fsrs] couldn't read the answer's review",
            expect.anything(),
        );
    });

    it("doesn't send a dropped answer after the stub is unsuspended", async () => {
        setup([due(67)]);
        stub(67).queue = -1;
        good(67);
        await t.settled();
        stub(67).queue = 2;
        await t.full();
        expect(answers()).toEqual([]);
    });

    it("waits while signed in to another Bunpro account", async () => {
        setup([due(69)]);
        world().userId = 2;
        t.forwardAnswer({ reviewId: 690, correct: true, at: NOW, token: "t" });
        await t.settled();
        expect(answers()).toEqual([]);
        expect(await t.loadAnswers()).toHaveLength(1);
        expect(world().notices).toMatchObject([
            {
                kind: "warn",
                text: "You're signed in to Bunpro as user2, but the Anki deck is linked to user1. The bridge is paused until you sign in as user1 or set it up again in Settings.",
            },
        ]);
    });

    it("waits with every review's answer while signed in to another account", async () => {
        setup([due(87), due(88)]);
        world().userId = 2;
        await t.saveAnswer({ reviewId: 870, grade: 3, at: NOW });
        await t.saveAnswer({ reviewId: 880, grade: 3, at: NOW + 1 });
        await t.settled();
        expect(answers()).toEqual([]);
        expect(await t.loadAnswers()).toHaveLength(2);
    });

    it("stops at one notice when Anki is down for several answers", async () => {
        setup([due(89), due(94)]);
        world().ankiDown = true;
        await t.saveAnswer({ reviewId: 890, grade: 3, at: NOW });
        await t.saveAnswer({ reviewId: 940, grade: 3, at: NOW + 1 });
        await t.settled();
        expect(await t.loadAnswers()).toHaveLength(2);
        expect(notices().match(/Answer not sent/g)).toHaveLength(1);
    });

    it("drops an answer for an item that isn't bridged", async () => {
        setup([]);
        t.forwardAnswer({
            reviewId: 12345,
            correct: true,
            at: NOW,
            token: "t",
        });
        await t.settled();
        expect(await t.loadAnswers()).toEqual([]);
        expect(world().anki).toEqual([]);
    });
});

describe("a repeated answer", () => {
    /** The page's report of an answer a second time: Bunpro counted it once. */
    const again = (gp: number) =>
        t.reportAnswer({
            reviewId: gp * 10,
            correct: true,
            at: NOW + 2000,
            token: "u",
        });
    const good = (gp: number) =>
        t.forwardAnswer({
            reviewId: gp * 10,
            correct: true,
            at: NOW,
            token: "t",
        });
    const written = () => world().anki.filter((a) => a.startsWith("counts"));
    const ok = () =>
        world()
            .notices.filter((n) => n.kind === "ok")
            .map((n) => n.text);
    it("isn't sent, and only one console line says so", async () => {
        setup([due(60)]);
        good(60);
        await t.settled();
        world().notices.length = 0;
        world().bunpro.length = 0;
        const info = vi.spyOn(console, "info").mockImplementation(() => {});
        again(60);
        await t.settled();
        expect(answers()).toEqual(["answer 6000 3"]);
        expect(written()).toEqual(["counts 6001 6/0"]);
        expect(info).toHaveBeenCalledExactlyOnceWith(
            "[bunpro-fsrs] gp60: Bunpro counted no new answer, so a repeated Good wasn't sent to Anki.",
        );
        expect(world().notices).toEqual([]);
        expect(world().bunpro).toEqual([]);
        expect(await t.loadAnswers()).toEqual([]);
    });

    it("leaves the answer before it to be followed and told once, when both wait", async () => {
        setup([due(60)]);
        world().ankiDown = true;
        good(60);
        again(60);
        await t.settled();
        world().ankiDown = false;
        world().notices.length = 0;
        await t.settled();
        expect(answers()).toEqual(["answer 6000 3"]);
        expect(written()).toEqual(["counts 6001 6/0"]);
        expect(ok()).toEqual([goodEntry(60), followed(60, 7)]);
        expect(nextOf(60)).toBeGreaterThan(NOW);
        expect(await t.loadAnswers()).toEqual([]);
    });

    it("isn't one when Bunpro counted both waiting Goods", async () => {
        setup([due(60)]);
        world().ankiDown = true;
        good(60);
        t.forwardAnswer({
            reviewId: 600,
            correct: true,
            at: NOW + 2000,
            token: "u",
        });
        await t.settled();
        world().ankiDown = false;
        await t.settled();
        expect(answers()).toEqual(["answer 6000 3", "answer 6000 3"]);
        expect(written().at(-1)).toBe("counts 6001 7/0");
    });

    it.each([
        ["below", "8/0"],
        ["above", "3/0"],
    ])(
        "sends a Good when Bunpro's count is %s the stub's",
        async (_, counts) => {
            setup([{ ...due(60), counts }]);
            good(60);
            await t.settled();
            expect(answers()).toEqual(["answer 6000 3"]);
        },
    );

    it("sends it when Bunpro's review can't be read", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        setup([due(60)]);
        world().failPaths.set("/reviews/hydrate_reviewables", 500);
        again(60);
        await t.settled();
        expect(answers()).toEqual(["answer 6000 3"]);
        expect(await t.loadAnswers()).toEqual([]);
        expect(warn).toHaveBeenCalledWith(
            "[bunpro-fsrs] couldn't check for a repeat",
            expect.anything(),
        );
    });

    it("sends it when Bunpro's review isn't found", async () => {
        setup([due(60)]);
        world().reviews.delete(60);
        again(60);
        await t.settled();
        expect(answers()).toEqual(["answer 6000 3"]);
    });

    it("sends a Good to a stub that names no item", async () => {
        setup([due(60)]);
        stub(60).type = "";
        again(60);
        await t.settled();
        expect(answers()).toEqual(["answer 6000 3"]);
    });

    it("sends an Again though Bunpro's count hasn't moved", async () => {
        setup([due(60)]);
        t.forwardAnswer({ reviewId: 600, correct: false, at: NOW, token: "t" });
        await t.settled();
        expect(answers()).toEqual(["answer 6000 1"]);
    });

    it("is compared with the counts an earlier send left unwritten", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        setup([due(60)]);
        world().before.updateNoteFields = () => {
            throw new Error("collection is locked");
        };
        good(60);
        await t.settled();
        expect(written()).toEqual([]);
        again(60);
        await t.settled();
        expect(answers()).toEqual(["answer 6000 3"]);
        expect(written()).toEqual(["counts 6001 6/0"]);
    });

    describe("that is an Again", () => {
        /** A miss on Bunpro's page: Bunpro holds it, then the page reports it. */
        const miss = (gp: number, at = NOW) =>
            t.forwardAnswer({
                reviewId: gp * 10,
                correct: false,
                at,
                token: `m${at}`,
            });
        /** The page's report of that miss a second time: Bunpro held it once. */
        const missAgain = (gp: number) =>
            t.reportAnswer({
                reviewId: gp * 10,
                correct: false,
                at: NOW + 2000,
                token: "u",
            });
        const quiet = () =>
            vi.spyOn(console, "info").mockImplementation(() => {});
        /** A card mid-relearning, with its Agains in Anki and Bunpro's misses. */
        const relearning = (gp: number, misses: number, agains = 1) => {
            setup([{ ...due(gp), queue: 1, misses }]);
            for (let id = 1; id <= agains; id++)
                world().reviewLog.push({ cardId: gp * 100, id, ease: 1 });
        };

        it("isn't sent, and only one console line says so", async () => {
            setup([due(60)]);
            miss(60);
            await t.settled();
            world().notices.length = 0;
            world().bunpro.length = 0;
            const info = quiet();
            missAgain(60);
            await t.settled();
            expect(answers()).toEqual(["answer 6000 1"]);
            expect(written()).toEqual(["counts 6001 5/0"]);
            expect(info).toHaveBeenCalledExactlyOnceWith(
                "[bunpro-fsrs] gp60: Bunpro counted no new answer, so a repeated Again wasn't sent to Anki.",
            );
            expect(world().notices).toEqual([]);
            expect(world().bunpro).toEqual([]);
            expect(await t.loadAnswers()).toEqual([]);
        });

        it("leaves the real Good to count one answer and one miss", async () => {
            setup([due(60)]);
            quiet();
            miss(60);
            await t.settled();
            missAgain(60);
            await t.settled();
            t.forwardAnswer({
                reviewId: 600,
                correct: true,
                at: NOW + 3000,
                token: "g",
            });
            await t.settled();
            expect(answers()).toEqual(["answer 6000 1", "answer 6000 3"]);
            expect(written().at(-1)).toBe("counts 6001 6/1");
        });

        it("leaves the one before it to be followed and told once, when both wait", async () => {
            setup([due(60)]);
            quiet();
            world().ankiDown = true;
            miss(60);
            missAgain(60);
            await t.settled();
            world().ankiDown = false;
            world().notices.length = 0;
            await t.settled();
            expect(answers()).toEqual(["answer 6000 1"]);
            expect(ok()).toEqual([
                expect.stringMatching(/^gp60: Again sent to Anki → relearning/),
            ]);
            expect(await t.loadAnswers()).toEqual([]);
        });

        it("isn't one when Bunpro holds both misses", async () => {
            setup([due(60)]);
            miss(60);
            await t.settled();
            miss(60, NOW + 2000);
            await t.settled();
            expect(answers()).toEqual(["answer 6000 1", "answer 6000 1"]);
        });

        it("isn't one when Bunpro holds both waiting misses", async () => {
            setup([due(60)]);
            world().ankiDown = true;
            miss(60);
            miss(60, NOW + 2000);
            await t.settled();
            world().ankiDown = false;
            await t.settled();
            expect(answers()).toEqual(["answer 6000 1", "answer 6000 1"]);
        });

        it.each([
            ["a review card", 2],
            ["a learning card", 1],
        ])("is sent to %s", async (_, cardType) => {
            setup([{ ...due(60), queue: 1, cardType, misses: 1 }]);
            world().reviewLog.push({ cardId: 6000, id: 1, ease: 1 });
            missAgain(60);
            await t.settled();
            expect(answers()).toEqual(["answer 6000 1"]);
        });

        it("is sent when Bunpro holds no misses, as after a passed wrap-up", async () => {
            relearning(60, 0);
            missAgain(60);
            await t.settled();
            expect(answers()).toEqual(["answer 6000 1"]);
        });

        it("counts only the Agains since Bunpro started the review over", async () => {
            relearning(60, 1);
            review(60).started = 2;
            missAgain(60);
            await t.settled();
            expect(answers()).toEqual(["answer 6000 1"]);
        });

        it.each([
            [
                "Bunpro's review can't be read",
                () =>
                    world().failPaths.set("/reviews/hydrate_reviewables", 500),
            ],
            [
                "the review log can't be read",
                () => {
                    world().before.getReviewsOfCards = () => {
                        delete world().before.getReviewsOfCards;
                        throw new Error("collection is locked");
                    };
                },
            ],
        ])("is sent when %s", async (_, fail) => {
            const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
            relearning(60, 1);
            fail();
            missAgain(60);
            await t.settled();
            expect(answers()).toEqual(["answer 6000 1"]);
            expect(warn).toHaveBeenCalledWith(
                "[bunpro-fsrs] couldn't check for a repeat",
                expect.anything(),
            );
        });

        it("is sent when Bunpro's review isn't found", async () => {
            relearning(60, 1);
            world().reviews.delete(60);
            missAgain(60);
            await t.settled();
            expect(answers()).toEqual(["answer 6000 1"]);
        });

        it("is sent when it is a lesson's", async () => {
            relearning(60, 1);
            await t.storeAnswer({
                reviewId: 600,
                grade: 1,
                at: NOW,
                fromLesson: true,
            });
            await t.settled();
            expect(answers()).toEqual(["answer 6000 1"]);
        });
    });
});

describe("an answer to an item Bunpro schedules with its own FSRS", () => {
    it("reaches Anki, moving nothing on Bunpro and showing no error", async () => {
        setup([{ ...due(520), fsrs: true }]);
        t.forwardAnswer({ reviewId: 5200, correct: true, at: NOW, token: "t" });
        await t.settled();
        expect(answers()).toEqual(["answer 52000 3"]);
        expect(world().bunpro).toEqual([]);
        expect(world().notices).toEqual([
            {
                kind: "ok",
                stats: expect.any(Array) as unknown,
                text: goodEntry(520),
            },
        ]);
    });
});

describe("re-parking an item Bunpro schedules with its own FSRS", () => {
    it("is refused before any write, even at the right stage", async () => {
        const { BunproFsrsError, repark } = await import("@/bridge/repark");
        setup([{ gp: 521, fsrs: true, streak: 7, next: NOW + 12 * D }]);
        const item = { type: "GrammarPoint" as const, id: 521 };
        await expect(repark(item, 5210, 7)).rejects.toThrow(BunproFsrsError);
        expect(world().bunpro).toEqual([]);
    });
});

describe("waiting answers", () => {
    it("send a review's two answers in the order they were given", async () => {
        setup([due(70)]);
        // Stored out of order: a miss, then its wrap-up re-ask.
        await t.saveAnswer({ reviewId: 700, grade: 3, at: NOW + 2 });
        await t.saveAnswer({ reviewId: 700, grade: 1, at: NOW + 1 });
        await t.settled();
        expect(answers()).toEqual(["answer 7000 1", "answer 7000 3"]);
        expect(await t.loadAnswers()).toEqual([]);
    });

    it("are each told, and the last of a review's run followed on Bunpro", async () => {
        setup([due(74), due(75)]);
        await t.saveAnswer({ reviewId: 740, grade: 3, at: NOW });
        await t.saveAnswer({ reviewId: 740, grade: 3, at: NOW + 1 });
        // Another review's answer behind them: their run ends there.
        await t.saveAnswer({ reviewId: 750, grade: 3, at: NOW + 2 });
        await t.settled();
        expect(answers()).toHaveLength(3);
        // gp74's two answers then its move; gp75's answer then its move.
        expect(world().notices.map((n) => n.text.split(" → ")[0])).toEqual([
            "gp74: Good sent to Anki",
            "gp74: Good sent to Anki",
            "gp74: stage 5",
            "gp75: Good sent to Anki",
            "gp75: stage 5",
        ]);
        expect(world().bunpro).toEqual(["set 740 7", "set 750 7"]);
    });

    it("move over from the old list on the next flush, and are sent", async () => {
        setup([due(71), due(72)]);
        world().gm.set("pendingAnswers", [
            { reviewId: 720, correct: false, at: NOW + 1 },
            { reviewId: 710, correct: true, at: NOW },
        ]);
        countedByBunpro(710);
        await t.settled();
        expect(answers()).toEqual(["answer 7100 3", "answer 7200 1"]);
        expect(world().gm.has("pendingAnswers")).toBe(false);
        // An old tab writes the list again.
        world().gm.set("pendingAnswers", [
            { reviewId: 710, correct: true, at: NOW + 5 },
        ]);
        countedByBunpro(710);
        await t.settled();
        expect(answers()).toHaveLength(3);
        expect(world().gm.has("pendingAnswers")).toBe(false);
    });

    it("don't wait behind an entry that can't be read", async () => {
        setup([due(73)]);
        await t.putEntry("answers", "answer:1:0", { v: 1, reviewId: "x" });
        await t.saveAnswer({ reviewId: 730, grade: 3, at: NOW });
        await t.settled();
        expect(answers()).toEqual(["answer 7300 3"]);
        expect(await t.allEntries("answers")).toEqual([]);
    });
});

describe("when something fails", () => {
    it("still sends and re-parks when Anki's counts can't be written", async () => {
        setup([due(93)]);
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        world().before.updateNoteFields = () => {
            throw new Error("note is open in the editor");
        };
        t.forwardAnswer({ reviewId: 930, correct: true, at: NOW, token: "t" });
        await t.settled();
        expect(world().anki).toEqual(["answer 9300 3"]);
        expect(review(93).next).toBeGreaterThan(NOW);
        expect(await t.loadAnswers()).toEqual([]);
        expect(warn).toHaveBeenCalledWith(
            "[bunpro-fsrs] couldn't record Bunpro's counts",
            expect.any(Error),
        );
    });

    it("warns when Anki took the answer but its new date can't be read", async () => {
        setup([due(94)]);
        atReadAfterAnswer(() => {
            throw new Error("no such card");
        });
        t.forwardAnswer({ reviewId: 940, correct: true, at: NOW, token: "t" });
        await t.settled();
        expect(answers()).toEqual(["answer 9400 3"]);
        expect(world().bunpro).toEqual([]);
        expect(world().notices).toEqual([
            {
                kind: "error",
                stats: expect.any(Array) as unknown,
                text: "gp94: Good sent to Anki → ? (couldn't read the card: AnkiConnect cards.get: no such card). Reason: answered Correct on Bunpro.",
            },
        ]);
    });
});

describe("unusual cases", () => {
    it("keeps nothing while not linked", async () => {
        await t.clearLink();
        t.forwardAnswer({ reviewId: 880, correct: true, at: NOW, token: "t" });
        expect(await t.loadAnswers()).toEqual([]);
    });

    it("drops a waiting answer when the stored link can't be read", async () => {
        setup([due(88)]);
        await t.saveAnswer({ reviewId: 880, grade: 3, at: NOW });
        // E.g. left by a version that stored it differently.
        world().gm.set("ankiLink", { deck: "Bunpro" });
        await t.settled();
        expect(await t.loadAnswers()).toEqual([]);
        expect(world().anki).toEqual([]);
    });

    it("tells the user, and sends nothing, when IndexedDB can't store the answer", async () => {
        setup([due(81)]);
        Object.defineProperty(globalThis, "indexedDB", { value: undefined });
        t.forwardAnswer({ reviewId: 810, correct: true, at: NOW, token: "t" });
        await t.settled().catch(() => undefined);
        expect(world().notices.map((n) => n.kind)).toEqual(["error"]);
        expect(notices()).toMatch(
            /^Can't store answers in this browser's storage \(IndexedDB\): /,
        );
        expect(world().anki).toEqual([]);
    });

    it("tells the user when the waiting answers can't be read for sending", async () => {
        setup([due(82)]);
        vi.spyOn(IDBObjectStore.prototype, "getAllKeys").mockImplementation(
            () => {
                throw new Error("the disk is full");
            },
        );
        t.forwardAnswer({ reviewId: 820, correct: true, at: NOW, token: "t" });
        await t.settled().catch(() => undefined);
        expect(notices()).toBe(
            "Can't store answers in this browser's storage (IndexedDB): the disk is full",
        );
        expect(world().anki).toEqual([]);
    });

    it("keeps an answer when Anki fails on it, and sends it on the retry", async () => {
        setup([due(89)]);
        world().before.answerCards = () => {
            throw new Error("collection is locked");
        };
        t.forwardAnswer({ reviewId: 890, correct: true, at: NOW, token: "t" });
        await t.settled(); // the retry
        expect(world().notices.at(0)?.text).toBe(
            "Answer not sent to Anki yet: AnkiConnect answerCards: collection is locked It will be retried.",
        );
        expect(answers()).toEqual(["answer 8900 3"]);
        expect(await t.loadAnswers()).toEqual([]);
    });

    it("sends an answer again at once when Anki says it's not at top of queue", async () => {
        setup([due(85)]);
        world().queueMisses = 1;
        t.forwardAnswer({ reviewId: 850, correct: true, at: NOW, token: "t" });
        await t.settled();
        expect(answers()).toEqual(["answer 8500 3"]);
        expect(world().notices.map((n) => n.kind)).toEqual(["ok", "ok"]);
        expect(await t.loadAnswers()).toEqual([]);
    });

    it("keeps an answer Anki says twice is not at top of queue", async () => {
        setup([due(86)]);
        world().queueMisses = 99; // every try, the retries too
        t.forwardAnswer({ reviewId: 860, correct: true, at: NOW, token: "t" });
        await t.settled(); // the retry
        expect(world().notices.at(0)?.text).toBe(
            "Answer not sent to Anki yet: AnkiConnect answerCards: not at top of queue It will be retried.",
        );
        expect(answers()).toEqual([]);
        expect(await t.loadAnswers()).toHaveLength(1);
    });

    it("doesn't send an answer again for other Anki errors", async () => {
        setup([due(87)]);
        let requests = 0;
        world().before.answerCards = () => {
            requests++;
            throw new Error("collection is locked");
        };
        t.forwardAnswer({ reviewId: 870, correct: true, at: NOW, token: "t" });
        await t.settled();
        expect(requests).toBe(1);
    });

    it("keeps an answer when Anki's reply makes no sense, and sends it on the retry", async () => {
        setup([due(84)]);
        world().before.cardsInfo = () => null;
        t.forwardAnswer({ reviewId: 840, correct: true, at: NOW, token: "t" });
        await t.settled(); // the retry
        expect(world().notices.at(0)?.text).toMatch(
            /^Answer not sent to Anki yet: TypeError: /,
        );
        expect(answers()).toEqual(["answer 8400 3"]);
    });

    it("says none when Bunpro gave no next date", async () => {
        setup([due(83)]);
        // Re-parking's read after setting the stage.
        atHydrate(2, () => (review(83).next = null));
        t.forwardAnswer({ reviewId: 830, correct: true, at: NOW, token: "t" });
        await t.settled();
        expect(notices()).toBe(
            `${goodEntry(83)} | gp83: stage 5 → 7, next review none → ${when(nextOf(83))}. Reason: not due in Anki, where its interval is 10 d.`,
        );
    });

    it("leaves Bunpro alone for a day-dated learning step on an unknown day", async () => {
        setup([due(82)]);
        world().oldAnkiConnect = true;
        world().dayUnknown = true;
        atReadAfterAnswer(() => {
            stub(82).queue = 3;
        });
        t.forwardAnswer({ reviewId: 820, correct: true, at: NOW, token: "t" });
        await t.settled();
        expect(world().bunpro).toEqual([]);
        expect(notices()).toBe(
            "gp82: Good sent to Anki → learning. Reason: answered Correct on Bunpro.",
        );
    });
});

describe("the Web Lock", () => {
    afterEach(() => vi.unstubAllGlobals());

    it("isn't needed where the browser has none", async () => {
        vi.stubGlobal("navigator", {});
        setup([due(85)]);
        t.forwardAnswer({ reviewId: 850, correct: true, at: NOW, token: "t" });
        await t.settled();
        expect(answers()).toEqual(["answer 8500 3"]);
    });

    it("forwards without one when the browser refuses it", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        vi.stubGlobal("navigator", {
            locks: { request: () => Promise.reject(new Error("sandboxed")) },
        });
        setup([due(86)]);
        t.forwardAnswer({ reviewId: 860, correct: true, at: NOW, token: "t" });
        await t.settled();
        expect(answers()).toEqual(["answer 8600 3"]);
        expect(warn).toHaveBeenCalledWith(
            "bunpro-fsrs: no Web Lock, forwarding without one",
            expect.any(Error),
        );
    });

    it("runs the task as soon as it has the lock, with no wait for storage", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout"], now: NOW });
        vi.stubGlobal("navigator", {
            locks: {
                request: (_name: string, task: () => Promise<void>) => task(),
            },
        });
        setup([due(88)]);
        let took = false as boolean;
        world().before.answerCards = () => {
            took = true;
        };
        t.forwardAnswer({ reviewId: 880, correct: true, at: NOW, token: "t" });
        // Each step lets storage and the fakes' replies move on. A wait for
        // storage to settle (it was 100 ms) would outlast all of them.
        let steps = 0;
        while (!took && steps < 99) {
            await vi.advanceTimersByTimeAsync(1);
            steps++;
        }
        // Another tab's writes in IndexedDB are seen at once: nothing to wait for.
        expect(took).toBe(true);
        let settled = false as boolean;
        void t.settled().then(() => (settled = true));
        while (!settled) await vi.advanceTimersByTimeAsync(1);
        expect(answers()).toEqual(["answer 8800 3"]);
    });

    it("doesn't run the task twice when the lock fails after it ran", async () => {
        const error = vi.spyOn(console, "error").mockImplementation(() => {});
        vi.stubGlobal("navigator", {
            locks: {
                request: async (_name: string, task: () => Promise<void>) => {
                    await task();
                    throw new Error("lock lost");
                },
            },
        });
        setup([due(87)]);
        t.forwardAnswer({ reviewId: 870, correct: true, at: NOW, token: "t" });
        await t.settled().catch(() => undefined);
        expect(answers()).toEqual(["answer 8700 3"]);
        expect(error).toHaveBeenCalledWith(new Error("lock lost"));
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
                token: "t",
            });
        t.forwardAnswer({
            reviewId: 760,
            correct: false,
            at: NOW + 6,
            token: "t",
        });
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
        t.forwardAnswer({ reviewId: 800, correct: true, at: NOW, token: "t" });
        await t.settled();
        expect((await t.loadAnswers())[0]?.lesson).toEqual({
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
        await t.storeAnswer({ reviewId: 810, grade: 3, at: NOW });
        await t.full();
        // Bunpro already counted it (6); it went to Anki once, as this browser's answer.
        expect(answers()).toEqual(["answer 8100 3"]);
    });
});
