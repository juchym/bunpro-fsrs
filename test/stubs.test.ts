/**
 * Stub cards: planning one from Bunpro's state, creating them one at a time
 * or in bulk, reading their scheduling, and deleting them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Fsrs6 } from "@/anki/fsrs";
import type { ReviewState } from "@/bunpro/items";

import {
    DAY0,
    dayStart,
    FSRS6_DEFAULTS,
    resetWorld,
    setup,
    stub,
    world,
} from "./fakes/world";

let st: typeof import("@/anki/stubs");
const NOW = new Date(2026, 11, 13, 10, 0).getTime();
const LINK = {
    deckId: 1,
    deckName: "Bunpro",
    noteTypeId: 2,
    noteTypeName: "Bunpro stub",
    linkedAt: "2026-12-11T00:00:00.000Z",
};
/** Anki's today in the fake: 13 December, day DAY0, next day at 4 AM. */
const TODAY = {
    nextDayAt: new Date(2026, 11, 14, 4).getTime(),
    number: DAY0,
};
const FSRS = { fsrsParams6: FSRS6_DEFAULTS, sm2Retention: 0.9 };
const fsrs = new Fsrs6(FSRS6_DEFAULTS, 0.9);

beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    resetWorld();
    vi.resetModules();
    st = await import("@/anki/stubs");
});
afterEach(() => {
    vi.useRealTimers();
});

const item = (gp: number) => ({
    type: "GrammarPoint" as const,
    id: gp,
    title: `gp${gp}`,
    slug: `s${gp}`,
});
const at = (month: number, day: number, hour: number, year = 2026) =>
    new Date(year, month - 1, day, hour).toISOString();
function reviewOf(gp: number, state: Partial<ReviewState> = {}): ReviewState {
    return {
        id: gp * 10,
        item: { type: "GrammarPoint", id: gp },
        streak: 5,
        nextReview: at(12, 15, 3),
        timesStudied: 10,
        accuracy: 90,
        recurringMastered: false,
        updatedAt: null,
        startedAt: null,
        pendingMisses: 0,
        fsrs: false,
        ...state,
    };
}
const entry = (gp: number, state: Partial<ReviewState> = {}) => {
    const review = reviewOf(gp, state);
    return {
        item: item(gp),
        review,
        plan: st.planStub(review, {}, TODAY, 1, "later"),
    };
};

describe("planning a stub", () => {
    it("copies the stage's interval, the counts and the next review's Anki day", () => {
        expect(st.planStub(reviewOf(1), {}, TODAY, 1, "later")).toEqual({
            ivl: 4,
            factor: 2500,
            reps: 10,
            lapses: 1,
            // Bunpro's Dec 15, 3 AM is in Anki's Dec 14 (4 AM rollover).
            dueInDays: 1,
            dueRange: null,
            difficulty: null,
            neverAnswered: false,
            mastered: false,
        });
        // Further out than the interval: Bunpro's date all the same.
        expect(
            st.planStub(
                reviewOf(1, { nextReview: at(12, 23, 3) }),
                {},
                TODAY,
                1,
                "later",
            ).dueInDays,
        ).toBe(9);
        // 66% of 6: two misses, as Bunpro truncates 4/6.
        expect(
            st.planStub(
                reviewOf(1, { timesStudied: 6, accuracy: 66 }),
                {},
                TODAY,
                1,
                "later",
            ).lapses,
        ).toBe(2);
    });

    it("scales the interval by the SRS interval modifier", () => {
        expect(st.planStub(reviewOf(1), {}, TODAY, 2, "later").ivl).toBe(8);
        expect(st.planStub(reviewOf(1), {}, TODAY, 0.5, "later").ivl).toBe(2);
        // At least a day.
        expect(
            st.planStub(reviewOf(1, { streak: 1 }), {}, TODAY, 0.5, "later")
                .ivl,
        ).toBe(1);
    });

    it("rounds the interval up under Earlier, as stageForInterval needs", () => {
        // Stage 5 at x0.9 is 3.6 d.
        expect(st.planStub(reviewOf(1), {}, TODAY, 0.9, "later").ivl).toBe(3);
        expect(st.planStub(reviewOf(1), {}, TODAY, 0.9, "earlier").ivl).toBe(4);
    });

    it("is due on the Anki day the next review falls in, as Anki schedules", () => {
        const due = (nextReview: string | null, now?: number) =>
            st.planStub(reviewOf(1, { nextReview }), {}, TODAY, 1, "later", now)
                .dueInDays;
        // Anki's today runs to Dec 14, 4 AM.
        expect(due(at(12, 13, 23))).toBe(0);
        expect(due(at(12, 14, 3))).toBe(0); // daily timing's 3 AM
        expect(due(at(12, 14, 4))).toBe(1); // the rollover itself
        expect(due(at(12, 14, 23))).toBe(1);
        expect(due(at(12, 15, 3))).toBe(1);
        expect(due(at(12, 15, 4))).toBe(2);
        expect(due(at(12, 13, 9))).toBe(0); // already due
        expect(due(null)).toBe(0);
        // At 2 AM, Anki's day is still yesterday's: due now is due today.
        const night = new Date(2026, 11, 14, 2).getTime();
        for (const nextReview of [at(12, 14, 1), at(12, 14, 2)])
            expect(due(nextReview, night)).toBe(0);
    });

    it("starts a mastered item one interval out", () => {
        const plan = st.planStub(
            reviewOf(1, {
                streak: 12,
                nextReview: at(1, 1, 3, 2030),
                timesStudied: 0,
                accuracy: 0,
            }),
            {},
            TODAY,
            1,
            "later",
        );
        expect(plan).toMatchObject({
            ivl: 730,
            dueInDays: 730,
            // Anki's fuzz around 730 days.
            dueRange: [692, 768],
            mastered: true,
            neverAnswered: true,
            lapses: 0,
        });
    });

    it("spreads a mastered item around the modified interval", () => {
        const plan = (modifier: number) =>
            st.planStub(
                reviewOf(1, { streak: 12, nextReview: at(1, 1, 3, 2040) }),
                {},
                TODAY,
                modifier,
                "later",
            );
        expect(plan(0.5)).toMatchObject({ ivl: 365, dueRange: [345, 385] });
        expect(plan(2)).toMatchObject({ ivl: 1460, dueRange: [1385, 1535] });
        // Anki doesn't fuzz under 2.5 days.
        expect(plan(0.001)).toMatchObject({ ivl: 1, dueRange: [1, 1] });
    });

    it("keeps a mastered item's nearer date exactly, and no date as due now", () => {
        const plan = (nextReview: string | null) =>
            st.planStub(
                reviewOf(1, { streak: 12, nextReview }),
                {},
                TODAY,
                1,
                "later",
            );
        // Master+: back in about 8 months.
        expect(plan(at(8, 15, 3, 2027))).toMatchObject({
            dueInDays: 244,
            dueRange: null,
        });
        expect(plan(null)).toMatchObject({ dueInDays: 0, dueRange: null });
        // Exactly one interval out, and the day after that.
        const day = (n: number) => new Date(2026, 11, 13 + n, 9).toISOString();
        expect(plan(day(730))).toMatchObject({
            dueInDays: 730,
            dueRange: null,
        });
        expect(plan(day(731))).toMatchObject({
            dueInDays: 730,
            dueRange: [692, 768],
        });
    });

    it("replays the difficulty and picks the matching ease with FSRS-6 parameters", () => {
        const d = fsrs.replayD(10, 1);
        const plan = st.planStub(reviewOf(1), FSRS, TODAY, 1, "later");
        expect(plan.difficulty).toBe(d);
        expect(plan.factor).toBe(Math.round(fsrs.easeFor(d, 4) * 1000));
        // Historical retention defaults to 0.9.
        expect(
            st.planStub(
                reviewOf(1),
                { fsrsParams6: FSRS6_DEFAULTS },
                TODAY,
                1,
                "later",
            ),
        ).toEqual(plan);
    });

    it("keeps the ease at Anki's minimum of 1.3", () => {
        const review = reviewOf(1, {
            timesStudied: 20,
            accuracy: 25,
            streak: 11,
        });
        const d = fsrs.replayD(20, 15);
        expect(fsrs.easeFor(d, 176)).toBeLessThan(1.3);
        expect(st.planStub(review, FSRS, TODAY, 1, "later").factor).toBe(1300);
    });

    it("uses Anki's default ease without a full set of parameters", () => {
        for (const preset of [{ fsrsParams6: FSRS6_DEFAULTS.slice(0, 19) }, {}])
            expect(
                st.planStub(reviewOf(1), preset, TODAY, 1, "later"),
            ).toMatchObject({
                factor: 2500,
                difficulty: null,
            });
    });
});

describe("the linked deck", () => {
    it("reads the deck's preset", async () => {
        expect(await st.readLinkedPreset(LINK)).toEqual({
            deckName: "Bunpro",
            config: world().presets.get(1),
        });
    });

    it("refuses to add stubs once the deck or note type is gone", async () => {
        world().before.deckNameFromId = () => {
            throw new Error("deck was not found");
        };
        await expect(
            st.addStubNote(LINK, item(1), reviewOf(1)),
        ).rejects.toThrow("The linked deck or note type is gone from Anki.");
    });
});

describe("adding one stub", () => {
    it("adds a note and gives its card", async () => {
        expect(await st.addStubNote(LINK, item(1), reviewOf(1))).toEqual({
            noteId: 101,
            cardId: 100,
        });
    });

    it("fails if Anki made the note without a card", async () => {
        world().before.findCards = () => [];
        await expect(
            st.addStubNote(LINK, item(1), reviewOf(1)),
        ).rejects.toThrow("Anki made note 101 without a card.");
    });

    it("creates and schedules a stub for an item without one", async () => {
        await st.createStub(LINK, entry(1));
        expect(stub(1)).toMatchObject({ queue: 2, due: DAY0 + 1, goodIvl: 4 });
        await expect(st.createStub(LINK, entry(1))).rejects.toThrow(
            '"gp1" already has a stub.',
        );
    });

    it("reports a stub Anki didn't add", async () => {
        world().before.addNote = () => {
            throw new Error("cannot create note");
        };
        await expect(st.createStub(LINK, entry(1))).rejects.toThrow(
            "Couldn't create the stub: Anki didn't add the note.",
        );
    });

    it("finds no stub if Anki can't read its card", async () => {
        setup([{ gp: 1, next: null }]);
        world().before.cardsInfo = () => [];
        expect(await st.findStub(LINK, item(1))).toBeNull();
    });
});

describe("a card or note deleted between finding and reading", () => {
    it("finds no stub for a card gone by then", async () => {
        setup([{ gp: 1, next: null }]);
        world().before.cardsInfo = () => {
            world().stubs.delete(100);
        };
        expect(await st.findStub(LINK, item(1))).toBeNull();
    });

    it("lists the bridged items of the notes still there", async () => {
        setup([
            { gp: 1, next: null },
            { gp: 2, next: null },
        ]);
        world().before.notesInfo = () => {
            world().stubs.delete(100);
        };
        expect([...(await st.bridgedItems(LINK)).keys()]).toEqual([
            "GrammarPoint:2",
        ]);
    });
});

describe("the stub's state field", () => {
    const counts = (state: string) => {
        setup([{ gp: 1, next: null, rawCounts: state }]);
        return st.readStubs([100]).then(([read]) => ({
            counts: read?.counts,
            newer: read?.newer,
        }));
    };

    it("reads version 1, also with escaped quotes", async () => {
        const expected = { counts: { studied: 9, misses: 1 }, newer: false };
        expect(await counts('{"v":1,"times_studied":9,"misses":1}')).toEqual(
            expected,
        );
        expect(
            await counts(
                "{&quot;v&quot;:1,&quot;times_studied&quot;:9,&quot;misses&quot;:1}",
            ),
        ).toEqual(expected);
        // A state from a script that still kept when it last sent an answer.
        const at = "2026-12-14T20:13:36.266Z";
        expect(
            await counts(
                `{"v":1,"times_studied":9,"misses":1,"forwarded_at":"${at}"}`,
            ),
        ).toEqual({
            counts: { studied: 9, misses: 1 },
            newer: false,
        });
    });

    it("calls a state of a newer version newer, whatever else it holds", async () => {
        const newer = { counts: null, newer: true };
        expect(await counts('{"v":2,"times_studied":9,"misses":1}')).toEqual(
            newer,
        );
        expect(await counts('{"v":3,"answers":[1,2]}')).toEqual(newer);
    });

    it("calls a state without a version, empty or unreadable unreadable, not newer", async () => {
        const unreadable = { counts: null, newer: false };
        for (const state of [
            '{"times_studied":9,"misses":1}', // written before 1.0
            "",
            "not json",
            '{"v":1,"times_studied":-1,"misses":0}',
            '{"v":"2","times_studied":9,"misses":1}',
            '{"v":0,"times_studied":9,"misses":1}',
            '{"v":1.5,"times_studied":9,"misses":1}',
        ])
            expect(await counts(state)).toEqual(unreadable);
    });

    it("says whether the note type has the field", async () => {
        setup([{ gp: 1, next: null }]);
        expect((await st.readStubs([100]))[0]?.stateField).toBe(true);
        stub(1).counts = undefined;
        expect((await st.readStubs([100]))[0]).toMatchObject({
            stateField: false,
            counts: null,
        });
    });

    it("writes versioned state", async () => {
        setup([{ gp: 1, next: null }]);
        await st.writeCounts(101, { studied: 11, misses: 2 });
        expect(JSON.parse(stub(1).counts ?? "")).toEqual({
            v: 1,
            times_studied: 11,
            misses: 2,
        });
        await st.writeCounts(101, { studied: 12, misses: 2 });
        expect(JSON.parse(stub(1).counts ?? "")).toEqual({
            v: 1,
            times_studied: 12,
            misses: 2,
        });
    });

    it("gives a new stub the version", async () => {
        await st.addStubNote(LINK, item(1), reviewOf(1));
        await st.createStubs(LINK, [entry(2)]);
        for (const gp of [1, 2])
            expect(JSON.parse(stub(gp).counts ?? "")).toEqual({
                v: 1,
                times_studied: 10,
                misses: 1,
            });
    });
});

describe("the misses of a plan and its stub", () => {
    it("are Bunpro's truncated accuracy worked back, not rounded", async () => {
        // 79 of 80 shows 98: one miss, where 80 × 2% would round to two.
        const review = reviewOf(1, { timesStudied: 80, accuracy: 98 });
        expect(st.planStub(review, {}, TODAY, 1, "later").lapses).toBe(1);
        await st.addStubNote(LINK, item(1), review);
        expect(JSON.parse(stub(1).counts ?? "")).toMatchObject({ misses: 1 });
    });
});

describe("creating stubs in bulk", () => {
    it("reports notes Anki didn't add and stubs whose values didn't stick", async () => {
        const w = world();
        w.before.addNote = () => {
            throw new Error("cannot create note");
        };
        w.before.setSpecificValueOfCard = () => [false];
        const result = await st.createStubs(LINK, [
            entry(1),
            entry(2),
            entry(3),
        ]);
        expect(result).toEqual({
            created: 1,
            made: [
                {
                    review: entry(3).review,
                    card: expect.objectContaining({
                        noteId: 301,
                        cardType: 2,
                    }) as unknown,
                },
            ],
            failed: [
                {
                    title: "gp1",
                    reason: "Anki didn't add the note",
                    review: entry(1).review,
                },
                {
                    title: "gp2",
                    reason: "its scheduling didn't stick",
                    review: entry(2).review,
                },
            ],
        });
        expect(w.stubs.has(200)).toBe(false);
        expect(w.stubs.has(300)).toBe(true);
    });

    it("counts a stub left new, or one Anki can't find, as failed", async () => {
        const w = world();
        w.before.setDueDate = () => [false];
        w.before.cardsInfo = () => {
            w.before.cardsInfo = () => [];
            return undefined;
        };
        const result = await st.createStubs(LINK, [entry(1)]);
        expect(result.failed).toEqual([
            {
                title: "gp1",
                reason: "its scheduling didn't stick",
                review: entry(1).review,
            },
        ]);
        world().stubs.clear();
        w.before.cardsInfo = () => [];
        expect((await st.createStubs(LINK, [entry(1)])).created).toBe(0);
    });

    it("keeps the result if the failed stubs can't be deleted", async () => {
        const w = world();
        w.before.setDueDate = () => [false];
        w.before.deleteNotes = () => {
            throw new Error("busy");
        };
        expect((await st.createStubs(LINK, [entry(1)])).failed).toHaveLength(1);
        expect(w.stubs.has(100)).toBe(true);
    });

    it("deletes a batch's new notes if a request fails midway", async () => {
        const w = world();
        w.before.cardsInfo = () => {
            throw new Error("collection closed");
        };
        await expect(
            st.createStubs(LINK, [entry(1), entry(2)]),
        ).rejects.toThrow("AnkiConnect cardsInfo: collection closed");
        expect(w.stubs.size).toBe(0);
        w.before.cardsInfo = () => {
            throw new Error("collection closed");
        };
        w.before.deleteNotes = () => {
            throw new Error("collection closed");
        };
        await expect(st.createStubs(LINK, [entry(1)])).rejects.toThrow(
            "AnkiConnect cardsInfo: collection closed",
        );
    });
});

describe("reading stubs", () => {
    it("reads a stub's card and fields", async () => {
        setup([{ gp: 1, next: null, counts: "10/1" }]);
        stub(1).type = " GrammarPoint ";
        expect(await st.readStubs([100])).toEqual([
            {
                reviewId: 10,
                item: { type: "GrammarPoint", id: 1 },
                name: "gp1",
                stateField: true,
                counts: { studied: 10, misses: 1 },
                newer: false,
                noteId: 101,
                cardId: 100,
                queue: 2,
                cardType: 2,
                due: DAY0,
                interval: 10,
                reps: 10,
                lapses: 1,
                factor: 2500,
            },
        ]);
    });

    it("tells suspended and buried cards apart", () => {
        expect([-3, -2, -1, 0, 1, 2, 3].map(st.blockedBy)).toEqual([
            "buried",
            "buried",
            "suspended",
            null,
            null,
            null,
            null,
        ]);
    });
});

describe("the stubs of a link", () => {
    it("lists and deletes them", async () => {
        setup([
            { gp: 1, next: null },
            { gp: 2, next: null },
            { gp: 3, next: null, model: "Basic" },
        ]);
        stub(2).type = "Kanji"; // no longer names a Bunpro item
        const bridged = await st.bridgedItems(LINK);
        expect([...bridged]).toEqual([
            [
                "GrammarPoint:1",
                {
                    noteId: 101,
                    reviewId: 10,
                    item: { type: "GrammarPoint", id: 1 },
                },
            ],
        ]);

        const storage = await import("@/storage");
        await storage.saveAnswer({ reviewId: 10, grade: 3, at: NOW });
        await storage.saveAnswer({ reviewId: 20, grade: 3, at: NOW });
        await st.deleteStubs([...bridged.values()]);
        expect((await storage.loadAnswers()).map((p) => p.reviewId)).toEqual([
            20,
        ]);
        // The one that names no item, and the other note type's.
        expect([...world().stubs.keys()]).toEqual([200, 300]);
    });
});

describe("Anki's review log", () => {
    const log = (cardId: number, id: number, ease = 3) =>
        world().reviewLog.push({ cardId, id, ease });

    it("counts a card's reviews since a time, that time included", async () => {
        setup([
            { gp: 1, next: null },
            { gp: 2, next: null },
        ]);
        log(100, NOW - 1);
        log(100, NOW);
        log(100, NOW + 5);
        log(100, NOW + 6, 0); // a manual reschedule, not an answer
        log(200, NOW + 5);
        expect(await st.countReviewsSince(100, NOW)).toBe(2);
        expect(await st.countReviewsSince(100, NOW + 6)).toBe(0);
        expect(await st.countReviewsSince(200, NOW)).toBe(1);
    });

    it("tells which cards have any review-log row, ease 0 included", async () => {
        setup([
            { gp: 1, next: null },
            { gp: 2, next: null },
            { gp: 3, next: null },
        ]);
        log(100, NOW, 0);
        log(300, NOW);
        expect(await st.cardsWithReviews([100, 200, 300, 999])).toEqual(
            new Set([100, 300]),
        );
    });

    it("counts none for a card Anki doesn't have", async () => {
        expect(await st.countReviewsSince(999, 0)).toBe(0);
    });

    describe("the answers since a moment", () => {
        const rows = (...eases: number[]) =>
            eases.map((ease, i) => ({ id: 100 + i, ease }));

        it("counts Goods, and those directly after an Again as missed", () => {
            expect(st.answersSince(rows(3, 1, 3, 3, 1, 1, 3), 0)).toEqual({
                goods: 4,
                missedGoods: 2,
                open: 0,
            });
        });

        it("ignores rows before the moment, even an Again just before it", () => {
            expect(st.answersSince(rows(3, 1, 3, 3), 102)).toEqual({
                goods: 2,
                missedGoods: 0,
                open: 0,
            });
        });

        it("takes rows from the moment itself, in order of ID", () => {
            const unsorted = [
                { id: 100, ease: 1 },
                { id: 99, ease: 3 },
                { id: 101, ease: 3 },
            ];
            expect(st.answersSince(unsorted, 100)).toEqual({
                goods: 1,
                missedGoods: 1,
                open: 0,
            });
        });

        it("doesn't count ease 0 rows as Goods, or as the Again before one", () => {
            expect(st.answersSince(rows(0, 3, 1, 0, 3), 0)).toEqual({
                goods: 2,
                missedGoods: 0,
                open: 0,
            });
        });

        it("tells the Agains open at the end, from the rows since only", () => {
            expect(st.answersSince(rows(1, 1, 3, 1, 1), 103)).toEqual({
                goods: 0,
                missedGoods: 0,
                open: 2,
            });
            expect(st.answersSince(rows(1, 1, 3, 1, 1), 100)).toMatchObject({
                open: 2,
            });
        });

        it("orders the rows by ID before reading them", () => {
            expect(
                st.answersSince(
                    [
                        { id: 30, ease: 3 },
                        { id: 20, ease: 1 },
                    ],
                    10,
                ),
            ).toEqual({ goods: 1, missedGoods: 1, open: 0 });
        });

        it("counts none without rows", () => {
            expect(st.answersSince([], 0)).toEqual({
                goods: 0,
                missedGoods: 0,
                open: 0,
            });
        });
    });

    describe("the misses of the open attempt", () => {
        const eases = (...rows: number[]) => {
            setup([{ gp: 1, next: null }]);
            // Unsorted, as the rows may come.
            rows.forEach((ease, i) => log(100, NOW + i, ease));
            world().reviewLog.reverse();
        };

        it("counts the Agains at the end, newest first by ID", async () => {
            eases(3, 1, 3, 1, 1);
            expect(await st.openMisses(100)).toBe(2);
        });

        it("counts none after a Good", async () => {
            eases(1, 3);
            expect(await st.openMisses(100)).toBe(0);
        });

        it("stops at a reset or reschedule", async () => {
            eases(1, 0, 1, 1);
            expect(await st.openMisses(100)).toBe(2);
        });

        it("counts every row of a card that only has Agains", async () => {
            eases(1, 1, 1);
            expect(await st.openMisses(100)).toBe(3);
        });

        it("counts none for a card without rows", async () => {
            expect(await st.openMisses(999)).toBe(0);
        });
    });
});

describe("a stub's scheduling", () => {
    /** Anki's card record for the stub, as cards.get gives it. */
    async function status(
        scheduling: Record<string, unknown>,
        preset: object = FSRS,
    ) {
        setup([{ gp: 1, next: null }]);
        const [found] = await st.readStubs([100]);
        if (!found) throw new Error("no stub");
        world().before["cards.get"] = () => ({
            scheduling: {
                type: "review",
                due: { kind: "day", day: DAY0 + 3 },
                intervalDays: 10,
                repetitions: 12,
                lapses: 1,
                sm2EasePermille: 2500,
                fsrsMemory: null,
                ...scheduling,
            },
        });
        return st.stubStatus(found, preset);
    }

    it("gives Anki's memory state and today's retrievability", async () => {
        expect(
            await status({ fsrsMemory: { difficulty: 5, stabilityDays: 20 } }),
        ).toEqual({
            type: "review",
            ivl: 10,
            factor: 2500,
            reps: 12,
            lapses: 1,
            dueInDays: 3,
            memory: { stability: 20, difficulty: 5, estimated: false },
            retrievability: fsrs.retrievability(7, 20),
        });
    });

    it("estimates the memory state of a card not yet answered in Anki", async () => {
        const memory = fsrs.stateFromSm2(2.5, 10);
        expect(await status({})).toMatchObject({
            memory: { ...memory, estimated: true },
            retrievability: fsrs.retrievability(7, memory.stability),
        });
        // Due further out than its interval (moved by hand): none elapsed.
        expect(
            (await status({ due: { kind: "day", day: DAY0 + 15 } }))
                .retrievability,
        ).toBe(1);
    });

    it("has no memory state without FSRS parameters or an interval", async () => {
        expect(await status({}, {})).toMatchObject({
            memory: null,
            retrievability: null,
        });
        expect(await status({ intervalDays: 0 })).toMatchObject({
            memory: null,
        });
        expect(await status({ type: "relearning" })).toMatchObject({
            memory: null,
        });
    });

    it("has no due day or retrievability while learning or relearning", async () => {
        const memory = { fsrsMemory: { difficulty: 5, stabilityDays: 20 } };
        expect(
            await status({
                ...memory,
                type: "relearning",
                due: { kind: "timestamp", at: at(12, 13, 10) },
            }),
        ).toMatchObject({ dueInDays: null, retrievability: null });
        expect(await status({ ...memory, type: "learning" })).toMatchObject({
            dueInDays: 3,
            retrievability: null,
        });
        expect(await status({ ...memory, due: null })).toMatchObject({
            dueInDays: null,
        });
        expect(await status({ ...memory, due: { kind: "day" } })).toMatchObject(
            { dueInDays: null },
        );
    });

    it("has no due day if Anki's day number is unknown", async () => {
        world().oldAnkiConnect = true;
        world().dayUnknown = true;
        expect(await status({})).toMatchObject({
            dueInDays: null,
            retrievability: null,
        });
    });
});

describe("Anki's day number from AnkiConnect", () => {
    /** The next getToday reply says `dayNumber`. */
    const says = (dayNumber: unknown) => {
        world().before["statistics.getToday"] = () => ({
            nextDayAt: new Date(TODAY.nextDayAt).toISOString(),
            dayNumber,
        });
    };

    it("is used without looking for a card", async () => {
        world().dayUnknown = true;
        expect(await st.ankiDay()).toEqual(TODAY);
        expect(world().searches).toEqual([]);
    });

    it("may be 0", async () => {
        says(0);
        expect((await st.ankiDay()).number).toBe(0);
        expect(world().searches).toEqual([]);
    });

    it("follows the next reply", async () => {
        expect((await st.ankiDay()).number).toBe(DAY0);
        says(DAY0 + 1);
        expect((await st.ankiDay()).number).toBe(DAY0 + 1);
    });

    it.each(["5", 1.5, null])(
        "is looked up if the reply says %j",
        async (dayNumber) => {
            says(dayNumber);
            expect((await st.ankiDay()).number).toBe(DAY0);
            expect(world().searches).not.toEqual([]);
        },
    );

    it("is used once AnkiConnect is updated, though a lookup failed today", async () => {
        world().oldAnkiConnect = true;
        world().dayUnknown = true;
        expect((await st.ankiDay()).number).toBeNull();
        world().oldAnkiConnect = false;
        expect((await st.ankiDay()).number).toBe(DAY0);
    });
});

describe("Anki's day number looked up", () => {
    beforeEach(() => {
        world().oldAnkiConnect = true;
    });

    it("keeps today's day number until Anki's next day", async () => {
        expect((await st.ankiDay()).number).toBe(DAY0);
        world().dayUnknown = true;
        expect((await st.ankiDay()).number).toBe(DAY0);
        vi.setSystemTime(new Date(2026, 11, 14, 5)); // past the 4 AM rollover
        expect(await st.ankiDay()).toEqual({
            nextDayAt: new Date(2026, 11, 15, 4).getTime(),
            number: null,
        });
    });

    it.each([1, -1, -2, -3, 4, -60, 60])(
        "finds it from a card due %i days from today",
        async (offset) => {
            world().dayCardOffset = offset;
            expect((await st.ankiDay()).number).toBe(DAY0);
        },
    );

    it("looks no further than 60 days", async () => {
        world().dayCardOffset = 61;
        expect((await st.ankiDay()).number).toBeNull();
    });

    it("goes past a search that fails", async () => {
        world().dayCardOffset = 1;
        world().before.findCards = () => {
            throw new Error("bad search");
        };
        expect((await st.ankiDay()).number).toBe(DAY0);
    });

    it("skips a found card that isn't due on a day", async () => {
        for (const due of [null, { kind: "day" }, { kind: "timestamp" }]) {
            vi.resetModules();
            st = await import("@/anki/stubs");
            world().before["cards.get"] = () => ({
                scheduling: { type: "review", due },
            });
            expect((await st.ankiDay()).number).toBeNull();
        }
    });

    it("gives when Anki next wants a card, if it can tell", async () => {
        setup([{ gp: 1, next: null }]);
        await st.ankiDay();
        const step = at(12, 13, 10);
        const wanted = async (due: unknown) => {
            world().before["cards.get"] = () => ({
                scheduling: { type: "relearning", intervalDays: 1, due },
            });
            return (await st.cardState(100)).due;
        };
        expect(await wanted({ kind: "day", day: DAY0 + 1 })).toBe(
            dayStart(DAY0 + 1),
        );
        expect(await wanted({ kind: "timestamp", at: step })).toBe(
            Date.parse(step),
        );
        for (const due of [
            null,
            { kind: "day" },
            { kind: "timestamp" },
            { kind: "new", at: step },
        ])
            expect(await wanted(due)).toBeNull();
    });
});
