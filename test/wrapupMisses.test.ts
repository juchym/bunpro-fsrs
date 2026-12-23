/** Misses given elsewhere that are still in wrap-up reach Anki when the review page opens. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DAY0, D, resetWorld, setup, world } from "./fakes/world";
import { load } from "./load";

let t: Awaited<ReturnType<typeof load>>;
let wrapup: typeof import("@/bridge/wrapupMisses");
const NOW = new Date(2026, 11, 13, 10, 0).getTime();
/** The last miss, as the record's updated_at tells. */
const MISSED = NOW - 3600e3;

beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    resetWorld();
    t = await load();
    wrapup = await import("@/bridge/wrapupMisses");
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

const answers = () => world().anki.filter((a) => a.startsWith("answer"));
const notices = () => world().notices.map((n) => n.text);

/** An item in wrap-up on Bunpro: 10 answers, one miss counted, its stub's log ending in `eases`. */
const waiting = (gp: number, ...eases: number[]) => {
    setup([
        {
            gp,
            studied: 10,
            acc: 90,
            counts: "10/1",
            due: DAY0 + 3,
            next: NOW + D,
        },
    ]);
    eases.forEach((ease, i) =>
        world().reviewLog.push({ cardId: gp * 100, id: NOW - 100 + i, ease }),
    );
};

/** What the review page reports for the item: `misses` misses counted. */
const record = (
    gp: number,
    misses: number,
    updatedAt: number | null = MISSED,
) => ({
    id: gp * 10,
    item: { type: "GrammarPoint" as const, id: gp },
    streak: 5,
    nextReview: new Date(NOW + D).toISOString(),
    timesStudied: 10,
    accuracy: 90,
    recurringMastered: false,
    updatedAt,
    startedAt: null,
    pendingMisses: misses,
    fsrs: false,
});

/** The page loads: the records are queued with the forwarding chain. */
async function pageLoads(...reviews: ReturnType<typeof record>[]) {
    t.enqueue(() => wrapup.queueWrapupMisses(reviews, NOW));
    await t.settled();
}

describe("misses given elsewhere, still in wrap-up", () => {
    it("sends one Again for each, with Bunpro's counts, and tells each", async () => {
        waiting(70, 3);
        await pageLoads(record(70, 2));
        expect(answers()).toEqual(["answer 7000 1", "answer 7000 1"]);
        expect(world().anki.filter((a) => a.startsWith("counts"))).toEqual([
            "counts 7001 10/1",
            "counts 7001 10/1",
        ]);
        expect(notices()).toEqual([
            "gp70: Recovered 2 misses still in wrap-up from a review started on another device; their exact times unknown. Sent 2 answers not yet in Anki (Again, Again).",
            // One notice for each Again, though the two read alike.
            expect.stringMatching(/^gp70: Again → relearning/),
            expect.stringMatching(/^gp70: Again → relearning/),
        ]);
        expect(world().notices.map((n) => n.kind)).toEqual(["ok", "ok", "ok"]);
        expect(await t.loadAnswers()).toEqual([]);
    });

    it("dates them a ms apart, the newest just before the time the list was seen", async () => {
        waiting(71, 3);
        world().refuse.add(7100);
        await pageLoads(record(71, 3));
        expect(await t.loadAnswers()).toMatchObject([
            { at: NOW - 3, grade: 1 },
            { at: NOW - 2, grade: 1 },
            { at: NOW - 1, grade: 1, wrapup: { misses: 3 } },
        ]);
    });

    it("dates them the same when the record changed after the list was seen", async () => {
        waiting(72, 3);
        world().refuse.add(7200);
        await pageLoads(record(72, 2, NOW + 5000));
        expect(await t.loadAnswers()).toMatchObject([
            { at: NOW - 2 },
            { at: NOW - 1 },
        ]);
    });

    it("dates them the same when the record has no updated_at", async () => {
        waiting(76, 3);
        world().refuse.add(7600);
        await pageLoads(record(76, 2, null));
        expect(await t.loadAnswers()).toMatchObject([
            { at: NOW - 2 },
            { at: NOW - 1 },
        ]);
    });

    it("leaves the times taken by a waiting answer of the review alone", async () => {
        waiting(77, 3);
        world().refuse.add(7700);
        // A Good (so no Again is heard) waiting at the first time they'd take.
        await t.saveAnswer({ reviewId: 770, grade: 3, at: NOW - 1 });
        await pageLoads(record(77, 2));
        expect(await t.loadAnswers()).toMatchObject([
            { at: NOW - 3, grade: 1 },
            { at: NOW - 2, grade: 1 },
            { at: NOW - 1, grade: 3 },
        ]);
    });

    it("doesn't leave times free for another review's waiting answer", async () => {
        waiting(79, 3);
        world().refuse.add(7900);
        await t.saveAnswer({ reviewId: 791, grade: 3, at: NOW - 1 });
        await pageLoads(record(79, 1));
        expect(
            (await t.loadAnswers()).filter((a) => a.reviewId === 790),
        ).toMatchObject([{ at: NOW - 1 }]);
    });

    it("tells one miss as a miss", async () => {
        waiting(73, 3);
        await pageLoads(record(73, 1));
        expect(notices()).toEqual([
            "gp73: Recovered 1 miss still in wrap-up from a review started on another device; its exact time unknown. Sent 1 answer not yet in Anki (Again).",
            expect.stringMatching(/^gp73: Again → /),
        ]);
    });

    it("warns when Anki's new date can't be read", async () => {
        waiting(74, 3);
        world().before["cards.get"] = () => {
            throw new Error("no such card");
        };
        await pageLoads(record(74, 1));
        expect(world().notices).toEqual([
            {
                kind: "ok",
                text: "gp74: Recovered 1 miss still in wrap-up from a review started on another device; its exact time unknown. Sent 1 answer not yet in Anki (Again).",
            },
            {
                kind: "error",
                text: "gp74: Again sent to Anki, but couldn't follow it on Bunpro: AnkiError: AnkiConnect cards.get: no such card",
            },
        ]);
    });

    it("sends the wrap-up answered here as Good after the Agains", async () => {
        waiting(75, 3);
        await pageLoads(record(75, 2));
        t.forwardAnswer({ reviewId: 750, correct: true, at: NOW, token: "t" });
        await t.settled();
        expect(answers()).toEqual([
            "answer 7500 1",
            "answer 7500 1",
            "answer 7500 3",
        ]);
    });
});

describe("an answer given here while the page's list waited for the lock", () => {
    it("sends the misses before the wrap-up's Good, which leaves the stub in review", async () => {
        waiting(88, 3);
        // A slow task (a full sync) holds the lock while the list is queued
        // and the wrap-up is passed.
        let release = () => {};
        t.enqueue(() => new Promise<void>((resolve) => (release = resolve)));
        t.enqueue(() => wrapup.queueWrapupMisses([record(88, 2)], NOW));
        t.forwardAnswer({
            reviewId: 880,
            correct: true,
            at: NOW + 5000,
            token: "t",
        });
        await new Promise((resolve) => setTimeout(resolve, 20));
        release();
        await t.settled();
        expect(answers()).toEqual([
            "answer 8800 1",
            "answer 8800 1",
            "answer 8800 3",
        ]);
        expect(world().stubs.get(8800)?.queue).toBe(2);
    });
});

describe("misses Anki already has", () => {
    it("queues nothing when the log ends with as many Agains", async () => {
        waiting(80, 3, 1, 1);
        await pageLoads(record(80, 2));
        expect(answers()).toEqual([]);
        expect(notices()).toEqual([]);
    });

    it("queues the one Again it lacks", async () => {
        waiting(81, 3, 1, 1);
        await pageLoads(record(81, 3));
        expect(answers()).toEqual(["answer 8100 1"]);
    });

    it("queues the misses once for two page loads in a row", async () => {
        waiting(82, 3);
        await pageLoads(record(82, 2));
        await pageLoads(record(82, 2));
        expect(answers()).toEqual(["answer 8200 1", "answer 8200 1"]);
    });

    it("queues them once while they wait for Anki", async () => {
        waiting(83, 3);
        world().refuse.add(8300);
        await pageLoads(record(83, 2));
        await pageLoads(record(83, 2));
        expect(await t.loadAnswers()).toHaveLength(2);
    });

    it("counts the Agains still waiting for Anki as heard", async () => {
        waiting(84, 3);
        world().refuse.add(8400);
        for (const at of [NOW - 20, NOW - 10])
            await t.saveAnswer({ reviewId: 840, grade: 1, at });
        await pageLoads(record(84, 2));
        expect(await t.loadAnswers()).toHaveLength(2);
        await pageLoads(record(84, 3));
        expect(await t.loadAnswers()).toHaveLength(3);
    });

    it("counts the Agains waiting after the ones in Anki's log", async () => {
        waiting(85, 3, 1);
        world().refuse.add(8500);
        await t.saveAnswer({ reviewId: 850, grade: 1, at: NOW - 10 });
        await pageLoads(record(85, 3));
        expect(await t.loadAnswers()).toHaveLength(2);
    });

    it("doesn't count an answer given after the page's list was seen", async () => {
        waiting(86, 3);
        world().refuse.add(8600);
        await t.saveAnswer({ reviewId: 860, grade: 1, at: NOW });
        await pageLoads(record(86, 1));
        expect(await t.loadAnswers()).toHaveLength(2);
    });

    it("doesn't count another review's waiting Agains", async () => {
        waiting(89, 3);
        // Another review's answer, waiting (it has no stub to go to).
        await t.saveAnswer({ reviewId: 891, grade: 1, at: NOW - 10 });
        await pageLoads(record(89, 1));
        expect(answers()).toEqual(["answer 8900 1"]);
    });

    it("doesn't count Agains before a waiting Good", async () => {
        waiting(87, 3);
        world().refuse.add(8700);
        await t.saveAnswer({ reviewId: 870, grade: 1, at: NOW - 20 });
        await t.saveAnswer({ reviewId: 870, grade: 3, at: NOW - 10 });
        await pageLoads(record(87, 1));
        expect(await t.loadAnswers()).toHaveLength(3);
    });
});

describe("reviews it leaves alone", () => {
    it("handles the other reviews of the same page", async () => {
        const stub = { counts: "10/1", due: DAY0 + 3, next: NOW + D };
        setup([
            { gp: 90, ...stub },
            { gp: 91, ...stub },
            { gp: 92, ...stub, rawCounts: '{"v":2,"times_studied":10}' },
        ]);
        await pageLoads(
            record(90, 0), // no misses
            record(99, 2), // not bridged
            record(92, 2), // a newer script's stub
            record(91, 1), // handled
        );
        expect(answers()).toEqual(["answer 9100 1"]);
    });

    it("leaves an item Bunpro schedules with its own FSRS", async () => {
        waiting(94, 3);
        await pageLoads({ ...record(94, 2), fsrs: true });
        expect(answers()).toEqual([]);
        expect(await t.loadAnswers()).toEqual([]);
    });

    it("does nothing without a link", async () => {
        waiting(95, 3);
        await t.clearLink();
        await pageLoads(record(95, 2));
        expect(answers()).toEqual([]);
        expect(await t.loadAnswers()).toEqual([]);
    });
});

describe("when the answers can't be sent", () => {
    it("keeps them while Anki refuses the card", async () => {
        waiting(96, 3);
        world().refuse.add(9600);
        await pageLoads(record(96, 2));
        expect(answers()).toEqual([]);
        expect(await t.loadAnswers()).toHaveLength(2);
    });

    it("queues nothing when Anki is down", async () => {
        const error = vi.spyOn(console, "error").mockImplementation(() => {});
        waiting(97, 3);
        world().ankiDown = true;
        await pageLoads(record(97, 2));
        expect(await t.loadAnswers()).toEqual([]);
        expect(error).toHaveBeenCalled();
    });
});
