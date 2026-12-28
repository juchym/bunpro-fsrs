/** The Log's entries: their texts, and the statistics each keeps, as stored. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
    atHydrate,
    D,
    DAY0,
    dayStart,
    H,
    type ItemSpec,
    resetOnBunpro,
    resetWorld,
    review,
    setup,
    stub,
    world,
} from "./fakes/world";

import type { StubEntry } from "@/anki/stubs";
import {
    answerReason,
    bridgedEntry,
    moveEntry,
    noticeReport,
    summarize,
    type SyncReport,
    unbridgedEntry,
    type Why,
} from "@/bridge/entries";
import type { ReviewState } from "@/bunpro/items";
import { logDatabase } from "@/logDb";
import type { CardStats, ItemStats, StoredAnswer } from "@/storage";
import { when } from "@/util";

import { load } from "./load";

// The real one: what's asserted is what the Log stores.
vi.unmock("@/ui/notice");

const NOW = new Date(2026, 11, 13, 10, 0).getTime();

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    vi.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

const state = (streak: number, next: number | null): ReviewState => ({
    id: 10,
    item: { type: "GrammarPoint", id: 1 },
    streak,
    nextReview: next === null ? null : new Date(next).toISOString(),
    timesStudied: 11,
    accuracy: 90,
    recurringMastered: false,
    updatedAt: null,
    startedAt: null,
    pendingMisses: 0,
    fsrs: false,
});

describe("a move's entry", () => {
    const move = (
        why: Why,
        before: ReviewState,
        after: ReviewState | null,
    ): string =>
        moveEntry(
            "銀行",
            { item: before.item, reviewId: before.id, before, after },
            why,
        );
    const later = NOW + 3 * D;
    const park = {
        why: "park",
        stage: 7,
        interval: 11,
        blocked: null,
    } as const;

    it.each([
        [
            "made due",
            { why: "ankiDue", interval: 11 },
            state(7, later),
            state(6, NOW),
            `銀行: stage 7 → 6, next review ${when(later)} → ${when(NOW)}. Reason: due in Anki.`,
        ],
        [
            "made due, with no date before",
            { why: "ankiDue", interval: 11 },
            state(7, null),
            state(6, NOW),
            `銀行: stage 7 → 6, next review none → ${when(NOW)}. Reason: due in Anki.`,
        ],
        [
            "moved while due",
            { why: "ankiDue", interval: 11 },
            state(5, NOW - H),
            state(7, NOW),
            `銀行: stage 5 → 7, next review ${when(NOW - H)} → ${when(NOW)}. Reason: its Anki interval is 11 d.`,
        ],
        [
            "due on Bunpro at the right stage",
            park,
            state(7, NOW - H),
            state(7, later),
            `銀行: stage 7 → 7, next review ${when(NOW - H)} → ${when(later)}. Reason: not due in Anki.`,
        ],
        [
            "at the wrong stage",
            park,
            state(5, later),
            state(7, later),
            `銀行: stage 5 → 7, next review ${when(later)} → ${when(later)}. Reason: its Anki interval is 11 d.`,
        ],
        [
            "both wrong, with no date before",
            park,
            state(5, null),
            state(7, later),
            `銀行: stage 5 → 7, next review none → ${when(later)}. Reason: not due in Anki, where its interval is 11 d.`,
        ],
        [
            "of a buried card",
            { ...park, blocked: "buried" },
            state(5, later),
            state(7, later),
            `銀行: stage 5 → 7, next review ${when(later)} → ${when(later)}. Reason: its Anki interval is 11 d (its card is buried in Anki).`,
        ],
        [
            "added back and parked",
            { why: "addBack", moved: true, blocked: null },
            state(0, null),
            state(5, later),
            `銀行: added back to Bunpro reviews, stage 0 → 5, next review ${when(later)}. Reason: it isn't new in Anki.`,
        ],
        [
            "added back, the state unknown",
            { why: "addBack", moved: false, blocked: null },
            state(0, null),
            null,
            "銀行: added back to Bunpro reviews, stage ?, next review ?. Reason: it isn't new in Anki.",
        ],
        [
            "removed",
            { why: "ankiNew" },
            state(5, later),
            state(0, null),
            `銀行: removed from Bunpro reviews, was stage 5, next review ${when(later)}. Reason: it's new in Anki.`,
        ],
        [
            "halfway",
            { why: "halfway", stage: 7, error: "Bunpro said no." },
            state(7, later),
            state(6, NOW),
            `銀行: stage 7 → 6, next review ${when(later)} → ${when(NOW)}. Reason: moving it to stage 7 failed halfway (Bunpro said no).`,
        ],
    ] as const)("says it was %s", (_, why, before, after, text) => {
        expect(move(why, before, after)).toBe(text);
    });
});

describe("the reason of an answer", () => {
    const answer = (more: Partial<StoredAnswer>): StoredAnswer => ({
        reviewId: 10,
        grade: 3,
        at: NOW,
        ...more,
    });

    it.each([
        // Stored by 1.0.x, which didn't say where they're from.
        ["given here", {}, "answered Correct on Bunpro"],
        [
            "found",
            { review: state(5, null) },
            "answered Correct on another device",
        ],
        [
            "of the last 24 hours",
            { source: { kind: "last24h" } },
            "answered Correct on another device in the last 24 hours; exact time unknown",
        ],
        [
            "older, without its misses",
            { source: { kind: "older", reviews: 2 } },
            "2 reviews on another device, older than 24 hours, sent as one; times and order unknown.",
        ],
        [
            "older, all Missed",
            { grade: 1, source: { kind: "older", reviews: 2, missed: 2 } },
            "2 reviews on another device, older than 24 hours (2 Missed), sent as one; times and order unknown.",
        ],
        [
            "one older Missed review, recovered",
            {
                grade: 1,
                source: { kind: "older", reviews: 1, missed: 1 },
                recovered: true,
            },
            "1 review on another device, older than 24 hours (Missed); time unknown, recovered from the Log.",
        ],
    ] as const)("of one %s", (_, more, reason) => {
        expect(answerReason(answer(more), false)).toBe(reason);
    });
});

describe("a followed review's entry", () => {
    it("says its stub follows another Bunpro review", () => {
        expect(noticeReport("銀行", { kind: "replaced" })).toEqual({
            kind: "ok",
            text: "銀行: its stub follows another Bunpro review. Reason: Bunpro gave the item a new review.",
            about: { name: "銀行", changed: true },
        });
    });

    it("counts as a change of the item, unlike a kept schedule", () => {
        expect(noticeReport("銀行", { kind: "reset" }).about).toEqual({
            name: "銀行",
            changed: false,
        });
    });
});

describe("a manual sync's reports in Settings", () => {
    const about = (
        name: string,
        changed: boolean,
        kind: SyncReport["kind"] = "ok",
    ): SyncReport => ({ kind, text: name, about: { name, changed } });

    it.each(["ok", "warn"] as const)(
        "counts the rest as %s when that's the worst of them",
        (kind) => {
            const shown = summarize(
                [1, 2, 3, 4, 5, 6].map((i) => about(`p${i}`, false, kind)),
            );
            expect(shown.at(-1)).toEqual({
                kind,
                text: "and 1 more: see the Log.",
            });
        },
    );

    it("shows 5 problems without counting any more", () => {
        const five = [1, 2, 3, 4, 5].map((i) => about(`p${i}`, false, "warn"));
        expect(summarize(five)).toEqual(five);
    });

    it("shows the first 5 problems, counts the rest and the changed items", () => {
        const shown = summarize([
            { kind: "warn", text: "no item" },
            ...[1, 2, 3, 4, 5].map((i) => about(`p${i}`, false, "warn")),
            about("p6", false, "warn"),
            about("p7", false, "error"),
            ...Array.from({ length: 12 }, (_, i) => about(`c${i}`, true)),
            // A second change of one item.
            about("c0", true),
        ]);
        expect(shown.map(({ kind, text }) => `${kind} ${text}`)).toEqual([
            "warn no item",
            ...[1, 2, 3, 4, 5].map((i) => `warn p${i}`),
            "error and 2 more: see the Log.",
            "ok Changed 12 items: see the Log.",
        ]);
    });
});

/** A card of the fake's, as the Log keeps it when read with the stub. */
const card = (gp: number, more: Partial<CardStats> = {}): CardStats => ({
    cardId: gp * 100,
    type: "review",
    queue: 2,
    interval: 10,
    ease: 2500,
    reps: 10,
    lapses: 1,
    due: dayStart(DAY0),
    memory: null,
    ...more,
});

/** The same read with cards.get, which gives no queue. */
const fetched = (gp: number, more: Partial<CardStats> = {}): CardStats =>
    card(gp, { queue: null, ...more });

/** As an answered Good leaves the card. */
const afterGood = (gp: number) =>
    fetched(gp, { reps: 11, due: dayStart(DAY0 + 10) });

const item = (gp: number) => ({ type: "GrammarPoint" as const, id: gp });

/** The statistics of one item's entry. */
const stats = (
    gp: number,
    sides: Pick<ItemStats, "review" | "card">,
): ItemStats[] => [{ item: item(gp), reviewId: gp * 10, ...sides }];

let t: Awaited<ReturnType<typeof load>>;

/** The Log as stored, oldest first. */
const logged = async () =>
    (await t.loadNotifications("", Infinity)).entries.reverse();

/** The review as Bunpro has it now. */
const onBunpro = async (gp = 1): Promise<ReviewState> => {
    const { fetchRecordsFor } = await import("@/bunpro/items");
    const [found] = await fetchRecordsFor([item(gp)]);
    if (!found) throw new Error("no review");
    return found.review;
};

/** The requests for Anki's day from now on. */
function countDayRequests(): { asked: number } {
    const count = { asked: 0 };
    const hook = () => {
        count.asked++;
        world().before["statistics.getToday"] = hook;
    };
    world().before["statistics.getToday"] = hook;
    return count;
}

const fail = () => {
    throw new Error("no");
};

const freshLoad = async () => {
    resetWorld();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    t = await load();
};

describe("the statistics of a move in a sync", () => {
    const forgotten = { queue: 0, due: 1, streak: 6, next: NOW + 9 * D };
    const removed = { removed: true, streak: 0, next: null, studied: 0 };
    const step = NOW / 1000 + 600;

    beforeEach(freshLoad);

    it.each<[string, Omit<ItemSpec, "gp">, () => Partial<CardStats>]>([
        ["made due", { isDue: true, next: NOW + D }, () => ({})],
        [
            "parked",
            { streak: 3, due: DAY0 + 3, next: NOW + D },
            () => ({ due: dayStart(DAY0 + 3) }),
        ],
        [
            "added back and parked",
            { ...removed, due: DAY0 + 3 },
            () => ({ due: dayStart(DAY0 + 3) }),
        ],
        ["added back", { ...removed, isDue: true }, () => ({})],
        [
            "removed",
            forgotten,
            () => ({ type: "new", queue: 0, interval: 0, due: null }),
        ],
        [
            "made due while relearning",
            { isDue: true, next: NOW + D, queue: 1, due: step },
            () => ({ type: "relearning", queue: 1, due: step * 1000 }),
        ],
        [
            "parked while suspended",
            { streak: 3, queue: -1, due: DAY0 + 3, next: NOW + D },
            () => ({ queue: -1, due: dayStart(DAY0 + 3) }),
        ],
    ])("are stored when it was %s", async (_, spec, more) => {
        setup([{ gp: 1, counts: "10/1", ...spec }]);
        const before = await onBunpro();
        await t.full();
        expect((await logged()).map((e) => e.stats)).toEqual([
            stats(1, {
                review: { before, after: await onBunpro() },
                card: { before: card(1, more()) },
            }),
        ]);
    });

    it("have the review as far as a move made halfway got", async () => {
        setup([{ gp: 1, streak: 9, due: DAY0 + 1, next: NOW + 40 * D }]);
        world().failStage.add(7);
        const before = await onBunpro();
        await t.full();
        expect((await logged()).map((e) => e.stats)).toEqual([
            stats(1, {
                review: { before, after: await onBunpro() },
                card: { before: card(1, { due: dayStart(DAY0 + 1) }) },
            }),
        ]);
    });

    it("have no review after it if that couldn't be read", async () => {
        setup([{ gp: 1, counts: "10/1", ...removed, due: DAY0 + 3 }]);
        const before = await onBunpro();
        // The sync's read, then the one after adding it.
        atHydrate(2, () => (world().hydrateReply = "nonsense"));
        await t.full();
        const [added] = await logged();
        expect(added?.text).toBe(
            "gp1: added back to Bunpro reviews, stage ?, next review ?. Reason: it isn't new in Anki.",
        );
        expect(added?.stats).toEqual(
            stats(1, {
                review: { before, after: null },
                card: { before: card(1, { due: dayStart(DAY0 + 3) }) },
            }),
        );
    });

    it("writes no entry for a move found already made", async () => {
        const t = await load();
        setup([{ gp: 1, streak: 3, due: DAY0 + 3, next: NOW + D }]);
        // Parked between the sync's read and re-parking's.
        atHydrate(2, () =>
            Object.assign(review(1), { streak: 7, next: NOW + 8 * D }),
        );
        const out = await t.full();
        expect(world().bunpro).toEqual([]);
        expect(out.map((r) => r.text)).toEqual([
            "Nothing to change: Bunpro matches Anki for the bridged item.",
        ]);
    });

    it("says only that it was added back when parking finds nothing to move", async () => {
        const t = await load();
        setup([{ gp: 1, counts: "10/1", ...removed, due: DAY0 + 3 }]);
        // Parked before re-parking reads it: the third read of the sync.
        atHydrate(3, () =>
            Object.assign(review(1), { streak: 7, next: NOW + 8 * D }),
        );
        await t.full();
        expect((await logged()).map((e) => e.text)).toEqual([
            expect.stringMatching(
                /^gp1: added back to Bunpro reviews, stage 0, /,
            ),
        ]);
    });

    it("ask for Anki's day once a run, a quick check only to log something", async () => {
        setup([{ gp: 1, streak: 7, next: NOW + 12 * D, due: DAY0 + 10 }]);
        const quiet = countDayRequests();
        await t.quick();
        expect(quiet.asked).toBe(0);
        // A full check compares Bunpro's dates with Anki's.
        await t.full();
        expect(quiet.asked).toBe(1);
        expect(world().bunpro).toEqual([]);
        setup([
            { gp: 1, isDue: true, next: NOW + D },
            { gp: 2, isDue: true, next: NOW + D },
        ]);
        const busy = countDayRequests();
        await t.quick();
        // One for both entries.
        expect(busy.asked).toBe(1);
        // The manual run's "Nothing to change" is about no item.
        expect((await logged()).filter((e) => e.stats)).toHaveLength(2);
    });

    it.each([
        ["fails", () => (world().before["statistics.getToday"] = fail)],
        [
            "can't tell the day number",
            () => {
                world().oldAnkiConnect = true;
                world().dayUnknown = true;
            },
        ],
    ])("have no due date if Anki's day %s", async (_, break_) => {
        setup([{ gp: 1, isDue: true, next: NOW + D }]);
        break_();
        await t.quick();
        expect((await logged())[0]?.stats?.[0]?.card).toEqual({
            before: card(1, { due: null }),
        });
    });

    it("are stored for an item not synced, with no review Bunpro lacks", async () => {
        const inStep = { queue: -1, cardType: 1, due: step };
        setup([{ gp: 1, next: null, ...inStep }]);
        world().reviews.clear();
        await t.full();
        const its = card(1, {
            type: "learning",
            queue: -1,
            due: step * 1000,
        });
        expect((await logged()).map((e) => e.stats)).toEqual([
            stats(1, { review: { before: null }, card: { before: its } }),
        ]);
    });

    it("are stored for an item not moved", async () => {
        setup([{ gp: 1, streak: 9, due: DAY0 + 3, next: NOW - H }]);
        const before = await onBunpro();
        world().failStage.add(7);
        world().failStage.add(6);
        await t.full();
        const [entry] = await logged();
        expect(entry?.text).toMatch(/^gp1: not moved to stage 7\./);
        expect(entry?.stats).toEqual(
            stats(1, {
                review: { before },
                card: { before: card(1, { due: dayStart(DAY0 + 3) }) },
            }),
        );
    });

    it("are stored for a schedule kept after a reset on Bunpro", async () => {
        setup([{ gp: 1, due: DAY0 + 3, next: NOW + D }]);
        resetOnBunpro(1, NOW - H);
        stub(1).note = 1;
        const before = await onBunpro();
        await t.full();
        const [entry] = await logged();
        expect(entry?.text).toMatch(/^gp1: Anki schedule kept\./);
        expect(entry?.stats).toEqual(
            stats(1, {
                review: { before },
                card: { before: card(1, { due: dayStart(DAY0 + 3) }) },
            }),
        );
    });

    it("name the new review of a stub that follows one", async () => {
        setup([{ gp: 1, due: DAY0 + 10, next: NOW + 8 * D }]);
        stub(1).reviewId = 99;
        const before = await onBunpro();
        await t.full();
        const [entry] = await logged();
        expect(entry?.text).toMatch(/follows another Bunpro review/);
        expect(entry?.stats).toEqual(
            stats(1, {
                review: { before },
                card: { before: card(1, { due: dayStart(DAY0 + 10) }) },
            }),
        );
    });

    it("are stored for answers not sent as their switch is off", async () => {
        t.saveExperiments({ ...t.loadExperiments(), wrapups: false });
        setup([{ gp: 1, misses: 1, next: NOW - H }]);
        const before = await onBunpro();
        await t.full();
        const [entry] = await logged();
        expect(entry?.text).toMatch(/1 answer not sent to Anki/);
        expect(entry?.stats).toEqual(
            stats(1, { review: { before }, card: { before: card(1) } }),
        );
    });

    it("are stored for answers 1.0.x found and left out", async () => {
        setup([{ gp: 1, next: NOW + D }]);
        const before = await onBunpro();
        const none = { sent: 0, left: 0, grades: [] };
        await t.storeAnswer({
            reviewId: 10,
            grade: 3,
            at: NOW,
            review: before,
            found: {
                answered: 2,
                fromHistory: 1,
                sources: {
                    last24h: { sent: 0, left: 1, grades: [3] },
                    lastSession: none,
                    older: none,
                },
            },
        });
        await t.settled();
        const entries = await logged();
        expect(entries[1]?.text).toMatch(/1 answer not sent to Anki/);
        expect(entries[1]?.stats).toEqual(
            stats(1, { review: { before }, card: { before: card(1) } }),
        );
    });
});

describe("the statistics of an answer", () => {
    const due = { gp: 1, isDue: true, next: NOW - H };
    const answer = async (correct: boolean) => {
        t.forwardAnswer({ reviewId: 10, correct, at: NOW, token: "t" });
        await t.settled();
        return logged();
    };

    beforeEach(freshLoad);

    it("are both sides of the card and Bunpro's state, then the move's", async () => {
        setup([due]);
        stub(1).memory = { stability: 12, difficulty: 4 };
        const before = await onBunpro();
        world().hydrated.length = 0;
        const [sent, moved] = await answer(true);
        // The repeat check's read serves the Log; the other is re-parking's.
        expect(world().hydrated).toEqual([1, 1]);
        const memory = { stability: 12, difficulty: 4 };
        const answered = { ...before, timesStudied: 11 };
        expect(sent?.stats).toEqual(
            stats(1, {
                review: { before: null, after: answered },
                card: {
                    before: fetched(1, { memory }),
                    after: { ...afterGood(1), memory },
                },
            }),
        );
        expect(moved?.stats).toEqual(
            stats(1, {
                review: { before: answered, after: await onBunpro() },
                card: { before: { ...afterGood(1), memory } },
            }),
        );
    });

    it("read Bunpro's state once for an Again, after Anki took it", async () => {
        setup([due]);
        const [sent] = await answer(false);
        expect(world().hydrated).toEqual([1]);
        const step = new Date(stub(1).due * 1000).getTime();
        expect(sent?.stats).toEqual(
            stats(1, {
                review: { before: null, after: await onBunpro() },
                card: {
                    before: fetched(1),
                    after: fetched(1, {
                        type: "relearning",
                        interval: 1,
                        reps: 11,
                        lapses: 2,
                        due: step,
                    }),
                },
            }),
        );
    });

    it("have no review if Bunpro can't give it for an Again", async () => {
        setup([due]);
        world().failPaths.set("/reviews/hydrate_reviewables", 500);
        const [sent] = await answer(false);
        expect(world().anki).toContain("answer 100 1");
        expect(sent?.kind).toBe("ok");
        expect(sent?.stats?.[0]?.review).toEqual({ before: null, after: null });
        expect(await t.loadAnswers()).toEqual([]);
    });

    it("have no card before if it can't be read, and the answer goes", async () => {
        setup([due]);
        world().before["cards.get"] = fail;
        const [sent] = await answer(true);
        expect(world().anki).toContain("answer 100 3");
        expect(sent?.kind).toBe("ok");
        expect(sent?.stats?.[0]?.card).toEqual({
            before: null,
            after: afterGood(1),
        });
        expect(await t.loadAnswers()).toEqual([]);
    });

    it("have no card before for a send found already taken", async () => {
        setup([due]);
        world().reviewLog.push({ cardId: 100, id: NOW, ease: 3 });
        await t.saveSending(100, {
            at: NOW - 1,
            grade: 3,
            counts: null,
            answerKey: `answer:10:${NOW}`,
        });
        await t.saveAnswer({ reviewId: 10, grade: 3, at: NOW });
        await t.settled();
        expect(world().anki).toEqual([]);
        expect((await logged())[0]?.stats?.[0]?.card.before).toBeNull();
    });

    it("chain the card through several answers of one review", async () => {
        setup([due]);
        await t.saveAnswer({ reviewId: 10, grade: 1, at: NOW - 1 });
        await t.saveAnswer({ reviewId: 10, grade: 3, at: NOW });
        await t.settled();
        const [again, good] = await logged();
        expect(again?.stats?.[0]?.card.before).toEqual(fetched(1));
        expect(again?.stats?.[0]?.card.after).toMatchObject({
            type: "relearning",
        });
        expect(good?.stats?.[0]?.card.before).toEqual(
            again?.stats?.[0]?.card.after,
        );
        expect(good?.stats?.[0]?.card.after).toMatchObject({ type: "review" });
    });

    it.each([
        ["suspended, on a Good", { queue: -1 }, true, true],
        ["suspended without counts", { queue: -1, counts: null }, true, true],
        ["suspended, on an Again", { queue: -1 }, false, false],
    ] as const)(
        "are what's known when the card is %s",
        async (_, spec, correct, known) => {
            setup([{ ...due, ...spec }]);
            const [held] = await answer(correct);
            expect(held?.stats).toEqual(
                stats(1, {
                    review: { before: known ? await onBunpro() : null },
                    card: { before: card(1, { queue: -1 }) },
                }),
            );
        },
    );

    it("are what's known when Anki refuses it", async () => {
        setup([due]);
        world().refuse.add(100);
        const [held] = await answer(true);
        expect(held?.stats).toEqual(
            stats(1, {
                review: { before: await onBunpro() },
                card: { before: card(1) },
            }),
        );
    });

    it("are stored for an answer a newer script's stub holds back", async () => {
        setup([{ ...due, rawCounts: '{"v":2}' }]);
        const [held] = await answer(true);
        expect(held?.stats).toEqual(
            stats(1, { review: { before: null }, card: { before: card(1) } }),
        );
    });

    it("are stored for a move after it that fails", async () => {
        setup([{ ...due, streak: 9 }]);
        world().failStage.add(6);
        const before = await onBunpro();
        const [, failed] = await answer(true);
        expect(failed?.text).toMatch(/^gp1: not moved to stage 7\./);
        expect(failed?.stats).toEqual(
            stats(1, {
                review: { before: { ...before, timesStudied: 11 } },
                card: { before: afterGood(1) },
            }),
        );
    });

    it("are stored for a move after it that fails halfway", async () => {
        setup([{ ...due, streak: 9 }]);
        world().failStage.add(7);
        const before = await onBunpro();
        const [, failed] = await answer(true);
        expect(failed?.text).toContain("moving it to stage 7 failed halfway");
        expect(failed?.stats).toEqual(
            stats(1, {
                review: {
                    before: { ...before, timesStudied: 11 },
                    after: await onBunpro(),
                },
                card: { before: afterGood(1) },
            }),
        );
    });
});

/** Entries to bridge gp1… with, which have reviews and no stubs. */
async function unbridged(n: number): Promise<StubEntry[]> {
    const { planStub } = await import("@/anki/stubs");
    const gps = Array.from({ length: n }, (_, i) => i + 1);
    setup(gps.map((gp) => ({ gp, next: NOW + 2 * D })));
    for (const gp of gps) world().stubs.delete(gp * 100);
    return Promise.all(
        gps.map(async (gp) => {
            const review = await onBunpro(gp);
            return {
                item: { ...item(gp), title: `gp${gp}`, slug: `s${gp}` },
                review,
                plan: planStub(
                    review,
                    {},
                    { nextDayAt: NOW + 18 * H, number: DAY0 },
                    1,
                    "later",
                    NOW,
                ),
            };
        }),
    );
}

describe("the statistics of bridging", () => {
    let items: typeof import("@/bridge/bridgeItems");
    const link = () => {
        const link = t.loadLink();
        if (!link) throw new Error("not linked");
        return link;
    };
    const one = async (n = 1) => {
        const [entry] = await unbridged(n);
        if (!entry) throw new Error("nothing");
        return entry;
    };
    /** A new stub's card as planned from the review. */
    const made = (gp: number) =>
        card(gp, { interval: 4, due: dayStart(DAY0 + 2) });

    beforeEach(async () => {
        await freshLoad();
        items = await import("@/bridge/bridgeItems");
    });

    it("are the review it was made from and the new card", async () => {
        const entry = await one();
        await items.bridgeItem(link(), entry);
        const [bridged] = await logged();
        expect(bridged?.text).toBe(
            `gp1: bridged at stage 5, due in Anki ${when(dayStart(DAY0 + 2))}, interval 4 d. Reason: you bridged it.`,
        );
        expect(bridged?.stats).toEqual(
            stats(1, {
                review: { before: entry.review },
                card: { before: null, after: made(1) },
            }),
        );
    });

    it("say the due date is unknown with Anki's day unknown", async () => {
        const entry = await one();
        world().oldAnkiConnect = true;
        world().dayUnknown = true;
        await items.bridgeItem(link(), entry);
        const [bridged] = await logged();
        expect(bridged?.text).toContain("due ? in Anki, interval 4 d");
        expect(bridged?.stats?.[0]?.card.after?.due).toBeNull();
    });

    it("are stored for a failure to bridge", async () => {
        const entry = await one();
        world().before.addNote = fail;
        await expect(items.bridgeItem(link(), entry)).rejects.toThrow();
        expect((await logged())[0]?.stats).toEqual(
            stats(1, {
                review: { before: entry.review },
                card: { before: null },
            }),
        );
    });

    it("are those of the stubs a big deck made, and of each it didn't", async () => {
        const entries = await unbridged(51);
        world().before.setSpecificValueOfCard = () => [false];
        await items.bridgeDeck(link(), "N5", entries, () => {});
        const all = await logged();
        expect(all).toHaveLength(2);
        expect(all[0]?.stats).toEqual(
            stats(1, {
                review: { before: entries[0]?.review ?? null },
                card: { before: null },
            }),
        );
        expect(all[1]?.stats?.map((s) => s.item.id)).toEqual(
            Array.from({ length: 50 }, (_, i) => i + 2),
        );
        expect(all[1]?.stats?.[0]).toEqual(
            stats(2, {
                review: { before: entries[1]?.review ?? null },
                card: { before: null, after: made(2) },
            })[0],
        );
    });

    it("are those made before a deck stopped", async () => {
        const entries = await unbridged(51);
        world().before.setDueDate = () => {
            world().before.cardsInfo = () => {
                world().before.addNote = () => {
                    world().ankiDown = true;
                };
                return undefined;
            };
            return undefined;
        };
        await expect(
            items.bridgeDeck(link(), "N5", entries, () => {}),
        ).rejects.toThrow();
        const [stopped] = await logged();
        expect(stopped?.stats).toHaveLength(50);
    });

    it("of unbridging are Bunpro's state and the card deleted", async () => {
        setup([{ gp: 1, streak: 12, next: NOW + D, due: DAY0 + 3 }]);
        const before = await onBunpro();
        await items.unbridgeItem("gp1", {
            noteId: 101,
            reviewId: 10,
            item: item(1),
        });
        const [entry] = await logged();
        expect(entry?.text).toBe(
            `gp1: unbridged at stage 12, was due in Anki ${when(dayStart(DAY0 + 3))}, interval 10 d. Reason: you unbridged it.`,
        );
        expect(entry?.stats).toEqual(
            stats(1, {
                review: { before },
                card: {
                    before: card(1, { due: dayStart(DAY0 + 3) }),
                    after: null,
                },
            }),
        );
    });

    const two = [1, 2].map((gp) => ({
        noteId: gp * 100 + 1,
        reviewId: gp * 10,
        item: item(gp),
    }));
    const pair = [
        { gp: 1, next: NOW + D },
        { gp: 2, next: NOW + D },
    ];

    it("of unbridging a deck are one per stub", async () => {
        setup(pair);
        await items.unbridge("N5", two);
        const [entry] = await logged();
        expect(entry?.stats).toEqual(
            [1, 2].map((gp) => ({
                item: item(gp),
                reviewId: gp * 10,
                review: {
                    before: expect.objectContaining({ id: gp * 10 }) as unknown,
                },
                card: { before: card(gp), after: null },
            })),
        );
    });

    it.each([
        [
            "Bunpro",
            () => world().failPaths.set("/reviews/hydrate_reviewables", 500),
            "gp1: unbridged, was due today in Anki, interval 10 d. Reason: you unbridged it.",
        ],
        [
            "Anki's read",
            () => (world().before.cardsInfo = fail),
            "gp1: unbridged at stage 5. Reason: you unbridged it.",
        ],
    ])(
        "of unbridging lack what %s fails to give",
        async (who, broken, text) => {
            setup([{ gp: 1, next: NOW + D }]);
            const before = await onBunpro();
            broken();
            await items.unbridgeItem("gp1", {
                noteId: 101,
                reviewId: 10,
                item: item(1),
            });
            expect(world().stubs.size).toBe(0);
            const [entry] = await logged();
            expect(entry?.text).toBe(text);
            expect(entry?.stats).toEqual(
                stats(1, {
                    review: { before: who === "Bunpro" ? null : before },
                    card: {
                        before: who === "Bunpro" ? card(1) : null,
                        after: null,
                    },
                }),
            );
        },
    );

    it("are left out for a stub that names no item", async () => {
        setup([{ gp: 1, next: NOW + D }]);
        await items.unbridge("N5", [{ noteId: 101, reviewId: 10, item: null }]);
        expect(world().stubs.size).toBe(0);
        const [entry] = await logged();
        expect(entry?.text).toBe("N5: unbridged 1 item.");
        expect(entry).not.toHaveProperty("stats");
    });

    it("are left out for one stub that names no item", async () => {
        setup([{ gp: 1, next: NOW + D }]);
        const nameless = { noteId: 101, reviewId: 10, item: null };
        await items.unbridgeItem("gp1", nameless);
        expect(world().stubs.size).toBe(0);
        const [entry] = await logged();
        expect(entry?.text).toBe("gp1: unbridged. Reason: you unbridged it.");
        expect(entry).not.toHaveProperty("stats");
    });

    it("have the card still there after a failure to unbridge", async () => {
        setup([{ gp: 1, next: NOW + D }]);
        const before = await onBunpro();
        world().before.deleteNotes = fail;
        await expect(items.unbridge("N5", two.slice(0, 1))).rejects.toThrow();
        expect((await logged())[0]?.stats).toEqual(
            stats(1, { review: { before }, card: { before: card(1) } }),
        );
    });

    describe("a new lesson", () => {
        const lesson = {
            ...item(1),
            title: "gp1",
            slug: "s1",
            misses: 0,
        };
        const bridge = async (reviewId = 10) => {
            const { bridgeLesson } = await import("@/bridge/autoBridge");
            return bridgeLesson(link(), reviewId, lesson);
        };
        const fresh = () => {
            setup([{ gp: 1, streak: 1, next: NOW + D }]);
            world().stubs.delete(100);
            t.saveAutoBridge({ GrammarPoint: true, Vocab: false });
        };
        const newCard = card(1, {
            type: "new",
            queue: 0,
            interval: 0,
            ease: 0,
            reps: 0,
            lapses: 0,
            due: null,
        });

        it("has the review and the new card", async () => {
            fresh();
            const before = await onBunpro();
            await bridge();
            const [entry] = await logged();
            expect(entry?.text).toBe(
                "gp1: bridged at stage 1, new in Anki. Reason: lesson done on Bunpro.",
            );
            expect(entry?.stats).toEqual(
                stats(1, {
                    review: { before },
                    card: { before: null, after: newCard },
                }),
            );
        });

        it("is bridged though the new card can't be read", async () => {
            fresh();
            world().before.cardsInfo = fail;
            expect(await bridge()).toMatchObject({ stub: null });
            expect((await logged())[0]?.stats?.[0]?.card).toEqual({
                before: null,
                after: null,
            });
        });

        it.each([
            [
                "the review was read",
                () => (world().before.addNote = fail),
                true,
            ],
            [
                "it wasn't",
                () =>
                    world().failPaths.set("/reviews/hydrate_reviewables", 500),
                false,
            ],
        ])("has no card if it fails where %s", async (_, broken, read) => {
            fresh();
            const before = await onBunpro();
            broken();
            await bridge();
            expect((await logged())[0]?.stats).toEqual(
                stats(1, {
                    review: { before: read ? before : null },
                    card: { before: null },
                }),
            );
        });
    });
});

describe("the statistics of a failed recovery", () => {
    const recover = {
        kind: "wrapup" as const,
        reviewId: 10,
        item: item(1),
        name: "gp1",
        counts: { studied: 10, misses: 1 },
    };
    const tried = async () => {
        const { recover: run } = await import("@/bridge/recover");
        t.addNotification("ok", "ignored", { recover });
        const [entry] = await logged();
        await run(entry?.id ?? 0);
        return (await logged()).at(-1);
    };

    beforeEach(freshLoad);

    it("has what was read of the item", async () => {
        setup([{ gp: 1, next: NOW + D, queue: -1 }]);
        const before = await onBunpro();
        const entry = await tried();
        expect(entry?.text).toContain("its card is suspended");
        expect(entry?.stats).toEqual(
            stats(1, {
                review: { before },
                card: { before: card(1, { queue: -1 }) },
            }),
        );
    });

    it("has nothing if nothing was read", async () => {
        setup([{ gp: 1, next: NOW + D }]);
        world().stubs.clear();
        expect((await tried())?.stats).toEqual(
            stats(1, { review: { before: null }, card: { before: null } }),
        );
    });

    it("has the stub if reading the review threw", async () => {
        setup([{ gp: 1, next: NOW + D }]);
        world().failPaths.set("/reviews/hydrate_reviewables", 500);
        const entry = await tried();
        expect(entry?.kind).toBe("error");
        expect(entry?.stats).toEqual(
            stats(1, { review: { before: null }, card: { before: card(1) } }),
        );
    });
});

describe("the stored Log", () => {
    beforeEach(freshLoad);

    const kept = stats(1, {
        review: { before: state(5, NOW), after: null },
        card: { before: card(1), after: null },
    });

    it("still lists an entry with the old change field", async () => {
        const old = {
            id: 1,
            at: NOW,
            kind: "ok",
            text: "moved",
            change: { reviewId: 10 },
        };
        await logDatabase(() => ({
            entries: [old],
            written: () => {},
        })).all();
        expect(await logged()).toEqual([
            { id: 1, at: NOW, kind: "ok", text: "moved" },
        ]);
    });

    it("keeps the statistics when the Recover button goes", async () => {
        t.addNotification("ok", "ignored", {
            recover: {
                kind: "wrapup",
                reviewId: 10,
                item: item(1),
                name: "gp1",
                counts: { studied: 10, misses: 1 },
            },
            stats: kept,
        });
        const [entry] = await logged();
        await t.removeRecover(entry?.id ?? 0);
        const [after] = await logged();
        expect(after).not.toHaveProperty("recover");
        expect(after?.stats).toEqual(kept);
    });
});

describe("the texts of bridging and unbridging", () => {
    const today = { nextDayAt: NOW + 18 * H, number: DAY0 };
    const later = NOW + 3 * D;
    const at = (due: number | null, type = "review") =>
        card(1, { due, type, interval: 176 });

    it.each([
        ["today", at(NOW), today, "due today in Anki"],
        ["before today", at(NOW - 3 * D), today, "due today in Anki"],
        [
            "tomorrow, as Anki's next day starts",
            at(today.nextDayAt),
            today,
            `due in Anki ${when(today.nextDayAt)}`,
        ],
        ["later", at(later), today, `due in Anki ${when(later)}`],
        ["on an unknown day", at(null), null, "due ? in Anki"],
        [
            "in a step, Anki's day unread",
            at(NOW),
            null,
            `due in Anki ${when(NOW)}`,
        ],
    ])("says a card is due %s", (_, stats, day, due) => {
        expect(bridgedEntry("銀行", 11, stats, day)).toBe(
            `銀行: bridged at stage 11, ${due}, interval 176 d. Reason: you bridged it.`,
        );
    });

    it.each([
        ["due today", at(NOW), "was due today in Anki, interval 176 d"],
        ["new", at(null, "new"), "was new in Anki"],
        ["learning", at(NOW, "learning"), "was learning in Anki"],
        ["relearning", at(NOW, "relearning"), "was relearning in Anki"],
    ])("says what a card that was %s was", (_, stats, was) => {
        expect(unbridgedEntry("銀行", 12, stats, today)).toBe(
            `銀行: unbridged at stage 12, ${was}. Reason: you unbridged it.`,
        );
    });

    it("leaves out what isn't known", () => {
        expect(unbridgedEntry("銀行", null, null, null)).toBe(
            "銀行: unbridged. Reason: you unbridged it.",
        );
    });
});
