/**
 * Detecting events for one stub: pure, so tested with plain objects.
 */
import { describe, expect, it } from "vitest";

import type { AnkiDay } from "@/anki/stubs";
import type { ReviewState } from "@/bunpro/items";
import {
    type DetectInput,
    detect,
    PREEMPT_MS,
    SETTLE_MS,
} from "@/bridge/detect";
import type { Step } from "@/bridge/events";

const NOW = new Date(2026, 11, 13, 10, 0).getTime();
/** Day 100 is today; the next one starts at 4 AM. */
const TODAY: AnkiDay = {
    nextDayAt: new Date(2026, 11, 14, 4).getTime(),
    number: 100,
};
/** Anki wants a stub due on day 101 when day 101 starts. */
const WANTED = TODAY.nextDayAt;
const HOUR = 60 * 60 * 1000;

const review = (state: Partial<ReviewState> = {}): ReviewState => ({
    id: 10,
    item: { type: "GrammarPoint", id: 1 },
    streak: 5,
    nextReview: new Date(NOW + 5 * HOUR).toISOString(),
    timesStudied: 4,
    accuracy: 75, // one miss in four
    recurringMastered: false,
    updatedAt: null,
    startedAt: null,
    pendingMisses: 0,
    ...state,
});

function input(
    over: Partial<DetectInput> = {},
    rev: Partial<ReviewState> = {},
): DetectInput {
    return {
        stub: {
            name: "Stub",
            reviewId: 10,
            counts: { studied: 4, misses: 1 },
            newer: false,
            queue: 2,
            due: 101,
            interval: 30,
        },
        review: review(rev),
        dueInAnki: false,
        hasHistory: true,
        now: NOW,
        full: true,
        today: TODAY,
        ...over,
    };
}

/** The plan's steps; fails if it isn't a list of steps. */
function stepsOf(i: DetectInput): Step[] {
    const plan = detect(i);
    if (plan.kind !== "steps") throw new Error(`plan is ${plan.kind}`);
    return plan.steps;
}
const kinds = (i: DetectInput) => stepsOf(i).map((s) => s.kind);
const iso = (ms: number) => new Date(ms).toISOString();

describe("a stub with newer state", () => {
    it("is a problem, whatever else is the case", () => {
        const plan = detect(
            input(
                {
                    stub: { ...input().stub, counts: null, newer: true },
                    dueInAnki: true,
                },
                { timesStudied: 9 },
            ),
        );
        expect(plan).toEqual({
            kind: "problem",
            key: "10:newer",
            text: "Stub (its bridge state was written by a newer version of this script: update the script)",
        });
    });
});

describe("without a review", () => {
    it("is a problem about the removed review", () => {
        expect(detect(input({ review: null }))).toEqual({
            kind: "problem",
            key: "10:removed",
            text: "Stub (not in your Bunpro reviews any more; unbridge it from its page if you removed it)",
        });
    });
});

describe("due status", () => {
    const past = iso(NOW - HOUR);
    const future = iso(NOW + 5 * HOUR);
    it.each([
        ["due in Anki and on Bunpro", true, past, ["inStep"]],
        ["due in Anki, not on Bunpro", true, future, ["ankiDue"]],
        ["due on Bunpro, not in Anki", false, past, ["bunproDue"]],
        ["due in neither", false, future, ["inStep"]],
        ["due on Bunpro exactly now", true, iso(NOW), ["inStep"]],
        ["due in Anki, no date on Bunpro", true, null, ["ankiDue"]],
        ["not due in Anki, no date on Bunpro", false, null, ["inStep"]],
    ])("%s", (_, dueInAnki, nextReview, expected) => {
        expect(kinds(input({ dueInAnki }, { nextReview }))).toEqual(expected);
    });

    it("lowers by the review, and parks to when Anki wants it", () => {
        const r = review({ nextReview: iso(NOW - HOUR) });
        expect(
            stepsOf(
                input({ dueInAnki: true }, { nextReview: iso(NOW + HOUR) }),
            ),
        ).toEqual([
            {
                kind: "ankiDue",
                review: review({ nextReview: iso(NOW + HOUR) }),
            },
        ]);
        expect(stepsOf(input({}, { nextReview: r.nextReview }))).toEqual([
            { kind: "bunproDue", review: r, wanted: WANTED, interval: 30 },
        ]);
    });

    it("reports a stage 0 item due in Anki", () => {
        expect(stepsOf(input({ dueInAnki: true }, { streak: 0 }))).toEqual([
            {
                kind: "problem",
                key: "10:stage0",
                text: "Stub (already at stage 0)",
            },
        ]);
    });

    it("lowers a stage 1 item", () => {
        expect(kinds(input({ dueInAnki: true }, { streak: 1 }))).toEqual([
            "ankiDue",
        ]);
    });

    it.each([
        ["no day", null],
        ["a day without a number", { nextDayAt: WANTED, number: null }],
    ])("reports an unreadable due date (%s)", (_, today) => {
        const steps = stepsOf(
            input({ today }, { nextReview: iso(NOW - HOUR) }),
        );
        expect(steps).toEqual([
            {
                kind: "problem",
                key: "10:nodate",
                text: "Stub (couldn't read its due date in Anki)",
            },
        ]);
    });
});

describe("an item mid-wrap-up on Bunpro", () => {
    // Changed just now, so its misses aren't looked at yet (see below).
    const open = { pendingMisses: 1, updatedAt: NOW };
    const past = iso(NOW - HOUR);
    it("is left alone though due on Bunpro and not in Anki", () => {
        expect(kinds(input({}, { ...open, nextReview: past }))).toEqual([
            "inStep",
        ]);
    });
    it("is left alone though it would be released soon", () => {
        const nextReview = iso(NOW + HOUR);
        expect(kinds(input({}, { ...open, nextReview }))).toEqual(["inStep"]);
    });
    it("is left alone though due in Anki and not on Bunpro", () => {
        const nextReview = iso(NOW + HOUR);
        expect(
            kinds(input({ dueInAnki: true }, { ...open, nextReview })),
        ).toEqual(["inStep"]);
    });
    it("is left alone at stage 0 or without a date", () => {
        expect(
            kinds(input({ dueInAnki: true }, { ...open, streak: 0 })),
        ).toEqual(["inStep"]);
        expect(
            kinds(input({ today: null }, { ...open, nextReview: past })),
        ).toEqual(["inStep"]);
    });
    it("still has its counts recorded", () => {
        const stub = { ...input().stub, counts: null };
        expect(kinds(input({ stub }, { ...open, nextReview: past }))).toEqual([
            "counts",
            "inStep",
        ]);
    });
    it("still has answers given elsewhere found", () => {
        expect(
            kinds(
                input(
                    {},
                    {
                        ...open,
                        updatedAt: NOW - SETTLE_MS,
                        timesStudied: 5,
                        accuracy: 80,
                    },
                ),
            ),
        ).toEqual(["found"]);
    });
    it("has its misses queued once it has been unchanged for a while", () => {
        const settled = { ...open, updatedAt: NOW - SETTLE_MS };
        expect(kinds(input({}, settled))).toEqual(["unheardMisses", "inStep"]);
        expect(kinds(input({}, { ...settled, updatedAt: null }))).toEqual([
            "unheardMisses",
            "inStep",
        ]);
    });
    it("has them queued after the counts are recorded, and the item still left alone", () => {
        const stub = { ...input().stub, counts: null };
        expect(kinds(input({ stub }, { ...open, updatedAt: null }))).toEqual([
            "counts",
            "unheardMisses",
            "inStep",
        ]);
    });
    it("has none queued while it is still changing", () => {
        const recent = { ...open, updatedAt: NOW - SETTLE_MS + 1 };
        expect(kinds(input({}, recent))).toEqual(["inStep"]);
    });
    it("is not a reason to skip the new-in-Anki branch", () => {
        const stub = { ...input().stub, queue: 0 };
        expect(kinds(input({ stub }, open))).toEqual(["ankiNew"]);
    });
});

describe("when Anki wants the stub", () => {
    const due = iso(NOW - HOUR);
    it("is the due time for an intraday step, without Anki's day", () => {
        const stub = {
            ...input().stub,
            queue: 1,
            due: (NOW + 2 * HOUR) / 1000,
        };
        expect(
            stepsOf(input({ stub, today: null }, { nextReview: due })),
        ).toEqual([
            {
                kind: "bunproDue",
                review: review({ nextReview: due }),
                wanted: NOW + 2 * HOUR,
                interval: null,
            },
        ]);
    });
    it("has no interval to follow for an interday step", () => {
        const stub = { ...input().stub, queue: 3, due: 100 };
        expect(stepsOf(input({ stub }, { nextReview: due }))).toEqual([
            {
                kind: "bunproDue",
                review: review({ nextReview: due }),
                wanted: new Date(2026, 11, 13, 4).getTime(),
                interval: null,
            },
        ]);
    });
    it("is the start of its day otherwise", () => {
        const stub = { ...input().stub, due: 100 };
        const steps = stepsOf(input({ stub }, { nextReview: due }));
        expect(steps).toEqual([
            {
                kind: "bunproDue",
                review: review({ nextReview: due }),
                wanted: new Date(2026, 11, 13, 4).getTime(),
                interval: 30,
            },
        ]);
    });
});

describe("a release soon, before Anki wants it", () => {
    const soon = (ms: number) => ({ nextReview: iso(NOW + ms) });
    it("moves it in a full check", () => {
        expect(kinds(input({}, soon(PREEMPT_MS - 1)))).toEqual(["bunproDue"]);
    });
    it("leaves one 70 minutes away", () => {
        expect(kinds(input({}, soon(PREEMPT_MS)))).toEqual(["inStep"]);
    });
    it("leaves one released when Anki wants it", () => {
        const stub = { ...input().stub, queue: 1, due: (NOW + HOUR) / 1000 };
        expect(kinds(input({ stub }, soon(HOUR)))).toEqual(["inStep"]);
    });
    it("moves one released a moment before Anki wants it", () => {
        const stub = {
            ...input().stub,
            queue: 1,
            due: (NOW + HOUR + 1000) / 1000,
        };
        expect(kinds(input({ stub }, soon(HOUR)))).toEqual(["bunproDue"]);
    });
    it("waits for a full check", () => {
        expect(kinds(input({ full: false }, soon(HOUR)))).toEqual(["inStep"]);
    });
    it("leaves it without Anki's day", () => {
        expect(kinds(input({ today: null }, soon(HOUR)))).toEqual(["inStep"]);
    });
    it("is not needed for a stub due in Anki", () => {
        expect(kinds(input({ dueInAnki: true }, soon(HOUR)))).toEqual([
            "ankiDue",
        ]);
    });
});

describe("counts", () => {
    const counts = { studied: 4, misses: 1 };
    it("are left alone when they match", () => {
        expect(kinds(input())).toEqual(["inStep"]);
    });
    it.each([
        ["fewer answers", { counts: { studied: 6, misses: 1 } }, {}],
        ["a different miss count", { counts: { studied: 4, misses: 0 } }, {}],
        ["none", { counts: null }, {}],
    ])("are recorded with %s in the stub", (_, stub, rev) => {
        const i = input({ stub: { ...input().stub, ...stub } }, rev);
        expect(stepsOf(i)).toEqual([
            { kind: "counts", counts },
            { kind: "inStep" },
        ]);
    });
    it("are recorded before the due rules", () => {
        const i = input({
            stub: { ...input().stub, counts: null },
            dueInAnki: true,
        });
        expect(kinds(i)).toEqual(["counts", "ankiDue"]);
    });
});

describe("answers given elsewhere", () => {
    const elsewhere = { timesStudied: 5, accuracy: 80 }; // one miss in five
    it("are brought in, and nothing else is looked at", () => {
        expect(stepsOf(input({ dueInAnki: true }, elsewhere))).toEqual([
            {
                kind: "found",
                reviewId: 10,
                misses: 0,
                answered: 1,
                review: review(elsewhere),
            },
        ]);
    });
    it("count how far the misses rose", () => {
        const i = input({}, { timesStudied: 6, accuracy: 50 });
        expect(stepsOf(i)).toEqual([
            {
                kind: "found",
                reviewId: 10,
                misses: 2,
                answered: 2,
                review: review({ timesStudied: 6, accuracy: 50 }),
            },
        ]);
    });
    const asOf = (updatedAt: number | null) =>
        detect(input({ dueInAnki: true }, { ...elsewhere, updatedAt })).kind;
    it("wait while the review has just changed", () => {
        expect(asOf(NOW - SETTLE_MS + 1)).toBe("skip");
    });
    it("go through once the review has settled", () => {
        expect(asOf(NOW - SETTLE_MS)).toBe("steps");
    });
    it("go through if Bunpro gave no time", () => {
        expect(asOf(null)).toBe("steps");
    });
});

describe("a drop in answers", () => {
    // The stub has 4 answers; Bunpro reset the item, then 1 was given.
    const reset = { timesStudied: 1, accuracy: 100, startedAt: NOW - HOUR };
    it("is a reset on Bunpro, and nothing else is looked at", () => {
        expect(stepsOf(input({ dueInAnki: true }, reset))).toEqual([
            {
                kind: "bunproReset",
                review: review(reset),
                startedAt: NOW - HOUR,
            },
        ]);
    });
    it("is a reset with no answers since, too", () => {
        const none = { ...reset, timesStudied: 0 };
        expect(kinds(input({}, none))).toEqual(["bunproReset"]);
    });
    const asOf = (updatedAt: number | null) =>
        detect(input({}, { ...reset, updatedAt })).kind;
    it("waits while the review has just changed", () => {
        expect(asOf(NOW - SETTLE_MS + 1)).toBe("skip");
    });
    it("goes through once the review has settled", () => {
        expect(asOf(NOW - SETTLE_MS)).toBe("steps");
        expect(asOf(null)).toBe("steps");
    });
    it("only has Bunpro's counts adopted if Bunpro gave no reset time", () => {
        expect(kinds(input({}, { ...reset, startedAt: null }))).toEqual([
            "counts",
            "inStep",
        ]);
    });
    it("isn't one when the answers only rose or stayed", () => {
        expect(kinds(input({}, { startedAt: NOW - HOUR }))).toEqual(["inStep"]);
        expect(
            kinds(input({}, { timesStudied: 5, startedAt: NOW - HOUR })),
        ).toEqual(["found"]);
    });
});

describe("a stub that is new in Anki", () => {
    const fresh = { ...input().stub, queue: 0, due: 3 };
    const reset = { streak: 0, timesStudied: 0, accuracy: 100 };
    it("has its review reset, whatever the due dates say", () => {
        const r = review();
        expect(stepsOf(input({ stub: fresh }))).toEqual([
            { kind: "ankiNew", review: r },
        ]);
        expect(
            kinds(
                input({ stub: fresh, dueInAnki: true }, { nextReview: null }),
            ),
        ).toEqual(["ankiNew"]);
    });

    it.each([
        ["stage 0 but studied", { streak: 0, timesStudied: 3 }],
        ["above stage 0 but never studied", { streak: 2, timesStudied: 0 }],
    ])("has its review reset if it is %s", (_, rev) => {
        expect(kinds(input({ stub: fresh }, rev))).toEqual(["ankiNew"]);
    });

    it("is a problem, not a reset, if it was never scheduled", () => {
        expect(stepsOf(input({ stub: fresh, hasHistory: false }))).toEqual([
            {
                kind: "problem",
                key: "10:unscheduled",
                text: "Stub (its stub was never scheduled in Anki; unbridge it and bridge it again)",
            },
        ]);
    });

    it("is left alone if its review is reset already, and not parked", () => {
        const past = { ...reset, nextReview: iso(NOW - HOUR) };
        expect(
            kinds(
                input(
                    { stub: { ...fresh, counts: { studied: 0, misses: 0 } } },
                    past,
                ),
            ),
        ).toEqual(["inStep"]);
    });

    it("records the counts of a review reset already", () => {
        expect(kinds(input({ stub: fresh }, reset))).toEqual([
            "counts",
            "inStep",
        ]);
    });

    it("takes answers found elsewhere first", () => {
        expect(
            kinds(input({ stub: fresh }, { timesStudied: 5, accuracy: 80 })),
        ).toEqual(["found"]);
    });
});

describe("a replaced review", () => {
    const replaced = { id: 11 };
    it("is followed, then judged afresh", () => {
        expect(kinds(input({ dueInAnki: true }, replaced))).toEqual([
            "reviewReplaced",
            "counts",
            "ankiDue",
        ]);
    });
    it("names the new review", () => {
        expect(stepsOf(input({}, replaced))[0]).toEqual({
            kind: "reviewReplaced",
            reviewId: 11,
        });
    });
    it("takes the old counts for none, even if they were higher", () => {
        const stub = { ...input().stub, counts: { studied: 9, misses: 0 } };
        expect(kinds(input({ stub }, replaced))).toEqual([
            "reviewReplaced",
            "counts",
            "inStep",
        ]);
    });
    it("takes the old counts for none, so answers aren't taken for new", () => {
        const stub = { ...input().stub, counts: { studied: 1, misses: 0 } };
        expect(kinds(input({ stub }, replaced))).toEqual([
            "reviewReplaced",
            "counts",
            "inStep",
        ]);
    });
});
