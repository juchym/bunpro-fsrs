/**
 * Detecting events for one stub: pure, so tested with plain objects.
 */
import { describe, expect, it } from "vitest";

import type { ReviewState } from "@/bunpro/items";
import { type DetectInput, detect } from "@/bridge/detect";
import type { Step } from "@/bridge/events";

const NOW = new Date(2026, 11, 13, 10, 0).getTime();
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
    fsrs: false,
    ...state,
});

function input(
    over: Partial<DetectInput> = {},
    rev: Partial<ReviewState> = {},
): DetectInput {
    return {
        stub: {
            name: "Stub",
            noteId: 1,
            reviewId: 10,
            counts: { studied: 4, misses: 1 },
            newer: false,
            cardType: 2,
            // Stage 5 is 4 d: invariant 6 holds for the default review.
            interval: 4,
        },
        review: review(rev),
        removed: false,
        dueInAnki: false,
        hasHistory: true,
        now: NOW,
        modifier: 1,
        stageRule: "later",
        correctDueStage: false,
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
            reason: "its stub was written by a newer version of this script; update the script",
        });
    });
});

describe("without a record of the item", () => {
    it("is a problem, whether or not the card is new", () => {
        const reason = "not found on Bunpro; unbridge it from its page";
        const problem = { kind: "problem", key: "10:removed", reason };
        expect(detect(input({ review: null }))).toEqual(problem);
        const stub = { ...input().stub, cardType: 0 };
        expect(detect(input({ review: null, stub }))).toEqual(problem);
    });
});

describe("an item Bunpro schedules with its own FSRS", () => {
    const problem = {
        kind: "problem",
        key: "10:fsrs",
        reason: "Bunpro schedules it with FSRS now; unbridge it from its page",
    };
    const fsrs = { fsrs: true };

    it.each<[string, Partial<DetectInput>, Partial<ReviewState>]>([
        ["due in Anki only", { dueInAnki: true }, {}],
        ["due on Bunpro only", {}, { nextReview: iso(NOW - HOUR) }],
        ["new in Anki", { stub: { ...input().stub, cardType: 0 } }, {}],
        ["removed from reviews", { removed: true }, { nextReview: null }],
        ["answered elsewhere", {}, { timesStudied: 9 }],
        ["with a new review", {}, { id: 11 }],
    ])("is only a problem when %s", (_, over, state) => {
        expect(detect(input(over, { ...fsrs, ...state }))).toEqual(problem);
    });

    it("comes after newer state", () => {
        const stub = { ...input().stub, newer: true };
        expect(detect(input({ stub }, fsrs))).toMatchObject({
            key: "10:newer",
        });
    });
});

describe("an item removed from reviews on Bunpro", () => {
    // Removed on Bunpro: stage 0 and no next review.
    const gone = { streak: 0, nextReview: null };
    const stubOf = (cardType: number, over = {}) => ({
        ...input().stub,
        cardType,
        ...over,
    });
    const removed = (stub: DetectInput["stub"], over = {}) =>
        input({ removed: true, stub, ...over }, gone);

    const addBack = (move: { stage: number; due: boolean } | null) => [
        { kind: "addBack", review: review(gone), move },
    ];

    it("is added back and parked when a review card isn't due in Anki", () => {
        expect(stepsOf(removed(stubOf(2)))).toEqual(
            addBack({ stage: 5, due: false }),
        );
    });
    it("is added back and parked at the stage of the Anki setting", () => {
        const stub = stubOf(2, { interval: 10 });
        expect(stepsOf(removed(stub, { stageRule: "earlier" }))).toEqual(
            addBack({ stage: 6, due: false }),
        );
    });
    it.each([
        [4, 5],
        [400, 11],
    ])(
        "is added back and left due at its stage when due in Anki (%i d)",
        (interval, stage) => {
            const stub = stubOf(2, { interval });
            expect(stepsOf(removed(stub, { dueInAnki: true }))).toEqual(
                addBack({ stage, due: true }),
            );
        },
    );
    it.each([
        [1, false],
        [3, false],
        [1, true],
        [3, true],
    ])(
        "is added back, not moved, while (re)learning in Anki (type %i, due: %s)",
        (cardType, dueInAnki) => {
            expect(stepsOf(removed(stubOf(cardType), { dueInAnki }))).toEqual(
                addBack(null),
            );
        },
    );
    it("is nothing to do when new in Anki", () => {
        expect(
            stepsOf(removed(stubOf(0), { dueInAnki: true, hasHistory: false })),
        ).toEqual([{ kind: "inStep" }]);
    });
    it("ignores the counts Bunpro kept", () => {
        const kept = { ...gone, timesStudied: 0, accuracy: 100 };
        const stub = stubOf(2, { counts: { studied: 9, misses: 2 } });
        expect(kinds(input({ removed: true, stub }, kept))).toEqual([
            "addBack",
        ]);
    });
});

describe("due status", () => {
    const past = iso(NOW - HOUR);
    const future = iso(NOW + 5 * HOUR);
    it.each([
        ["due in Anki and on Bunpro", true, past, ["inStep"]],
        ["due in Anki, not on Bunpro", true, future, ["ankiDue"]],
        ["due on Bunpro, not in Anki", false, past, ["park"]],
        ["due in neither", false, future, ["inStep"]],
        ["due on Bunpro exactly now", true, iso(NOW), ["inStep"]],
        ["due in Anki, no date on Bunpro", true, null, ["ankiDue"]],
        ["not due in Anki, no date on Bunpro", false, null, ["inStep"]],
    ])("%s", (_, dueInAnki, nextReview, expected) => {
        expect(kinds(input({ dueInAnki }, { nextReview }))).toEqual(expected);
    });

    it("lowers by the review, and parks to its interval's stage", () => {
        const r = review({ nextReview: iso(NOW - HOUR) });
        expect(
            stepsOf(
                input({ dueInAnki: true }, { nextReview: iso(NOW + HOUR) }),
            ),
        ).toEqual([
            {
                kind: "ankiDue",
                review: review({ nextReview: iso(NOW + HOUR) }),
                stage: 5,
            },
        ]);
        expect(stepsOf(input({}, { nextReview: r.nextReview }))).toEqual([
            { kind: "park", review: r, stage: 5 },
        ]);
    });

    it("makes a stage 0 item due in Anki due on Bunpro too", () => {
        expect(kinds(input({ dueInAnki: true }, { streak: 0 }))).toEqual([
            "ankiDue",
        ]);
    });

    it("lowers a stage 1 item", () => {
        expect(kinds(input({ dueInAnki: true }, { streak: 1 }))).toEqual([
            "ankiDue",
        ]);
    });
});

describe("an item mid-wrap-up on Bunpro", () => {
    // Changed just now: its misses are looked at all the same.
    const open = { pendingMisses: 1, updatedAt: NOW };
    const past = iso(NOW - HOUR);
    it("is left alone though due on Bunpro and not in Anki", () => {
        expect(kinds(input({}, { ...open, nextReview: past }))).toEqual([
            "unheardMisses",
            "inStep",
        ]);
    });
    it("is left alone though it would be released soon", () => {
        const nextReview = iso(NOW + HOUR);
        expect(kinds(input({}, { ...open, nextReview }))).toEqual([
            "unheardMisses",
            "inStep",
        ]);
    });
    // Review and relearning cards, in quick and full checks. The interval
    // gives stage 5; a relearning card goes one down (null).
    const cases = [
        { cardType: 2, correctDueStage: false, stage: 5 },
        { cardType: 2, correctDueStage: true, stage: 5 },
        { cardType: 3, correctDueStage: false, stage: null },
        { cardType: 3, correctDueStage: true, stage: null },
    ];
    const mid = (
        cardType: number,
        over: Partial<DetectInput>,
        nextReview: string,
    ) =>
        input(
            { stub: { ...input().stub, cardType }, ...over },
            { ...open, streak: 7, nextReview },
        );

    it.each(cases)(
        "is made due when due in Anki and not on Bunpro (type $cardType, full $correctDueStage)",
        ({ cardType, correctDueStage, stage }) => {
            const over = { dueInAnki: true, correctDueStage };
            expect(stepsOf(mid(cardType, over, iso(NOW + HOUR)))).toMatchObject(
                [{ kind: "unheardMisses" }, { kind: "ankiDue", stage }],
            );
        },
    );
    it.each(cases)(
        "isn't moved while due on both sides (type $cardType, full $correctDueStage)",
        ({ cardType, correctDueStage }) => {
            const over = { dueInAnki: true, correctDueStage };
            expect(kinds(mid(cardType, over, past))).toEqual([
                "unheardMisses",
                "inStep",
            ]);
        },
    );
    it.each(cases)(
        "isn't moved while not due in Anki (type $cardType, full $correctDueStage)",
        ({ cardType, correctDueStage }) => {
            for (const nextReview of [past, iso(NOW + HOUR)])
                expect(
                    kinds(mid(cardType, { correctDueStage }, nextReview)),
                ).toEqual(["unheardMisses", "inStep"]);
        },
    );
    it("still has its counts recorded", () => {
        const stub = { ...input().stub, counts: null };
        expect(kinds(input({ stub }, { ...open, nextReview: past }))).toEqual([
            "counts",
            "unheardMisses",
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
                        timesStudied: 5,
                        accuracy: 80,
                    },
                ),
            ),
        ).toEqual(["found"]);
    });
    it("has its misses queued at once, however recently it changed", () => {
        const changed = { ...open, updatedAt: NOW - 1 };
        expect(kinds(input({}, changed))).toEqual(["unheardMisses", "inStep"]);
        expect(kinds(input({}, { ...open, updatedAt: null }))).toEqual([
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
    it("is not a reason to skip the new-in-Anki branch", () => {
        const stub = { ...input().stub, cardType: 0 };
        expect(kinds(input({ stub }, open))).toEqual(["ankiNew"]);
    });
});

describe("a stub not due in Anki", () => {
    const due = { nextReview: iso(NOW - HOUR) };
    const soon = { nextReview: iso(NOW + 60 * 1000) };
    // Only the card type counts, not the queue: a suspended or buried card
    // keeps its type and its due day.
    const stubOf = (cardType: number) => ({
        ...input().stub,
        cardType,
    });

    it("is moved when it is due on Bunpro", () => {
        expect(kinds(input({}, due))).toEqual(["park"]);
    });
    it("is left alone until Bunpro releases it, even a minute before", () => {
        expect(kinds(input({}, soon))).toEqual(["inStep"]);
    });
    it.each([1, 3])(
        "is left alone though due on Bunpro while being (re)learned (type %i)",
        (cardType) => {
            expect(kinds(input({ stub: stubOf(cardType) }, due))).toEqual([
                "inStep",
            ]);
        },
    );
    it("is moved to its interval's stage when a review card, suspended or buried or not", () => {
        expect(stepsOf(input({ stub: stubOf(2) }, due))).toMatchObject([
            { kind: "park", stage: 5 },
        ]);
    });
    it("is new in Anki when of card type 0, in whatever queue", () => {
        expect(kinds(input({ stub: stubOf(0) }, due))).toEqual(["ankiNew"]);
    });
});

describe("the stage for the interval", () => {
    const stubOf = (interval: number, cardType = 2) => ({
        ...input().stub,
        cardType,
        interval,
    });
    const future = iso(NOW + 5 * HOUR);
    const past = iso(NOW - HOUR);

    it("is left alone when it holds", () => {
        expect(kinds(input({}, { streak: 5 }))).toEqual(["inStep"]);
    });
    it.each([
        ["too low", 4],
        ["too high", 6],
    ])("is parked when %s and not due on Bunpro", (_, streak) => {
        expect(
            stepsOf(input({}, { streak, nextReview: future })),
        ).toMatchObject([{ kind: "park", stage: 5 }]);
    });
    it("is parked at the highest stage no longer than the interval under Earlier", () => {
        expect(
            stepsOf(
                input(
                    {
                        stub: { ...input().stub, interval: 10 },
                        stageRule: "earlier",
                    },
                    { streak: 7, nextReview: future },
                ),
            ),
        ).toMatchObject([{ kind: "park", stage: 6 }]);
    });
    it("is parked when due on Bunpro at the right stage", () => {
        expect(stepsOf(input({}, { nextReview: past }))).toMatchObject([
            { kind: "park", stage: 5 },
        ]);
    });
    it.each([
        [1, 1, 3],
        [2, 1, 4],
        [3, 1, 5],
        [4, 1, 5],
        [5, 1, 6],
        [176, 1, 11],
        [177, 1, 12],
        [1000, 1, 12],
        // Stage 3 at x1.5 is 1.5 d, stage 4 3 d; stage 4 at x0.5 is 1 d.
        [1, 1.5, 3],
        [2, 1.5, 4],
        [3, 1.5, 4],
        [1, 0.5, 4],
        [2, 0.5, 5],
    ])("wants %i d at modifier %f to be stage %i", (days, modifier, stage) => {
        const steps = stepsOf(
            input({ stub: stubOf(days), modifier }, { streak: 1 }),
        );
        expect(steps).toMatchObject([{ kind: "park", stage }]);
    });
    it("is left alone while (re)learning, whatever the stage", () => {
        for (const cardType of [1, 3])
            expect(
                kinds(input({ stub: stubOf(4, cardType) }, { streak: 2 })),
            ).toEqual(["inStep"]);
    });
    it("is parked when suspended or buried (a review card)", () => {
        expect(kinds(input({}, { streak: 2 }))).toEqual(["park"]);
    });
    it("is left to invariant 4 when due in Anki, whatever the stage", () => {
        expect(
            kinds(
                input({ dueInAnki: true }, { streak: 2, nextReview: future }),
            ),
        ).toEqual(["ankiDue"]);
        expect(
            kinds(input({ dueInAnki: true }, { streak: 2, nextReview: past })),
        ).toEqual(["inStep"]);
    });
});

describe("the stage of an item made due", () => {
    const due = (over: Partial<DetectInput["stub"]> = {}) => ({
        dueInAnki: true,
        stub: { ...input().stub, interval: 10, ...over },
    });
    const stageOf = (over: Partial<DetectInput>) => {
        const step = stepsOf(input(over)).at(-1);
        if (step?.kind !== "ankiDue") throw new Error(`step is ${step?.kind}`);
        return step.stage;
    };

    // 10 d: stage 7 (12 d) under Later, 6 (8 d) under Earlier; at x2, 6
    // (16 d) and 5 (8 d).
    it.each([
        ["later", 1, 7],
        ["earlier", 1, 6],
        ["later", 2, 6],
        ["earlier", 2, 5],
    ] as const)("is the interval's (%s, x%d)", (stageRule, modifier, stage) => {
        expect(stageOf({ ...due(), stageRule, modifier })).toBe(stage);
    });

    it("is below Master even if the interval gives Master", () => {
        expect(stageOf(due({ interval: 400 }))).toBe(11);
    });

    it.each([1, 3])("is not given for a card of type %d", (cardType) => {
        expect(stageOf(due({ cardType }))).toBeNull();
    });
});

describe("an item due on both sides", () => {
    const past = iso(NOW - HOUR);
    const both = (
        over: Partial<DetectInput> = {},
        rev: Partial<ReviewState> = {},
        stub: Partial<DetectInput["stub"]> = {},
    ) =>
        input(
            {
                dueInAnki: true,
                correctDueStage: true,
                stub: { ...input().stub, interval: 10, ...stub },
                ...over,
            },
            { nextReview: past, ...rev },
        );
    const moveTo = (stage: number) => [{ kind: "ankiDue", stage }];

    // 10 d: stage 7 under Later, 6 under Earlier; at x2 stage 6.
    it.each([
        ["later", 1, 7],
        ["earlier", 1, 6],
        ["later", 2, 6],
    ] as const)(
        "is moved to its interval's stage in a full check (%s, x%d)",
        (stageRule, modifier, stage) => {
            for (const streak of [stage - 1, stage + 1])
                expect(
                    stepsOf(both({ stageRule, modifier }, { streak })),
                ).toMatchObject(moveTo(stage));
            expect(
                kinds(both({ stageRule, modifier }, { streak: stage })),
            ).toEqual(["inStep"]);
        },
    );

    it("is left alone in a quick check", () => {
        expect(kinds(both({ correctDueStage: false }, { streak: 3 }))).toEqual([
            "inStep",
        ]);
    });

    it("is moved below Master when its interval gives Master", () => {
        const long = { interval: 400 };
        expect(stepsOf(both({}, { streak: 12 }, long))).toMatchObject(
            moveTo(11),
        );
        expect(kinds(both({}, { streak: 11 }, long))).toEqual(["inStep"]);
    });

    it.each([1, 3])(
        "is left alone at any stage while (re)learning (type %i)",
        (cardType) => {
            for (const streak of [0, 3, 7, 12])
                expect(kinds(both({}, { streak }, { cardType }))).toEqual([
                    "inStep",
                ]);
        },
    );

    it("isn't moved mid-wrap-up", () => {
        expect(kinds(both({}, { streak: 3, pendingMisses: 1 }))).toEqual([
            "unheardMisses",
            "inStep",
        ]);
    });
});

describe("a Master item with Master+", () => {
    const master = { stub: { ...input().stub, interval: 400 } };
    const flagged = { recurringMastered: true };
    const past = iso(NOW - HOUR);
    const future = iso(NOW + 5 * HOUR);

    it("is parked at Master again when Master+ brings it back before Anki wants it", () => {
        expect(
            stepsOf(
                input(master, { ...flagged, streak: 12, nextReview: past }),
            ),
        ).toMatchObject([{ kind: "park", stage: 12 }]);
    });
    it("is left alone at Master while not due", () => {
        expect(
            kinds(
                input(master, { ...flagged, streak: 12, nextReview: future }),
            ),
        ).toEqual(["inStep"]);
    });
    it("is raised to Master when below it", () => {
        expect(
            stepsOf(
                input(master, { ...flagged, streak: 11, nextReview: future }),
            ),
        ).toMatchObject([{ kind: "park", stage: 12 }]);
    });
    it("is parked when not flagged, though due at Master", () => {
        expect(
            stepsOf(input(master, { streak: 12, nextReview: past })),
        ).toMatchObject([{ kind: "park", stage: 12 }]);
    });
    it("is parked when due below Master", () => {
        expect(
            stepsOf(
                input(master, { ...flagged, streak: 11, nextReview: past }),
            ),
        ).toMatchObject([{ kind: "park", stage: 12 }]);
    });
    it("is lowered to stage 11 under Earlier, which targets it for 400 d", () => {
        expect(
            stepsOf(
                input(
                    { ...master, stageRule: "earlier" },
                    { ...flagged, streak: 12, nextReview: past },
                ),
            ),
        ).toMatchObject([{ kind: "park", stage: 11 }]);
    });
    it("is parked when flagged but the target is lower", () => {
        expect(
            stepsOf(input({}, { ...flagged, streak: 12, nextReview: past })),
        ).toMatchObject([{ kind: "park", stage: 5 }]);
    });
});

describe("a (re)learning stub due in Anki", () => {
    it("is still lowered when not due on Bunpro", () => {
        for (const cardType of [1, 3])
            expect(
                kinds(
                    input({
                        stub: { ...input().stub, cardType },
                        dueInAnki: true,
                    }),
                ),
            ).toEqual(["ankiDue"]);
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
    it("are brought in at once, however recently the review changed", () => {
        const recent = { ...elsewhere, updatedAt: NOW - 1 };
        expect(kinds(input({ dueInAnki: true }, recent))).toEqual(["found"]);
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
    it("is found at once, however recently the review changed", () => {
        const recent = { ...reset, updatedAt: NOW - 1 };
        expect(kinds(input({}, recent))).toEqual(["bunproReset"]);
    });
    it("only has Bunpro's counts adopted if Bunpro gave no reset time", () => {
        expect(kinds(input({}, { ...reset, startedAt: null }))).toEqual([
            "counts",
            "inStep",
        ]);
    });
    it.each<[string, number, string[]]>([
        ["before", NOW - 2 * HOUR, ["counts", "inStep"]],
        ["at the moment", NOW - HOUR, ["counts", "inStep"]],
        ["after", NOW - HOUR + 1, ["bunproReset"]],
    ])(
        "is a reset only if Bunpro started the review over after the stub was made: %s",
        (_, startedAt, expected) => {
            const stub = { ...input().stub, noteId: NOW - HOUR };
            expect(kinds(input({ stub }, { ...reset, startedAt }))).toEqual(
                expected,
            );
        },
    );
    it("goes on with the rest of the plan when the stub was only ahead", () => {
        const stub = { ...input().stub, noteId: NOW };
        expect(kinds(input({ stub, dueInAnki: true }, reset))).toEqual([
            "counts",
            "ankiDue",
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
    const fresh = { ...input().stub, cardType: 0 };
    it("has its review removed, whatever the due dates say", () => {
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
    ])("has its review removed if it is %s", (_, rev) => {
        expect(kinds(input({ stub: fresh }, rev))).toEqual(["ankiNew"]);
    });

    it("is a problem, not a removal, if it was never scheduled", () => {
        expect(stepsOf(input({ stub: fresh, hasHistory: false }))).toEqual([
            {
                kind: "problem",
                key: "10:unscheduled",
                reason: "its stub was never scheduled in Anki; unbridge it and bridge it again",
            },
        ]);
    });

    it("has its review removed even if it is reset on Bunpro already", () => {
        const past = {
            streak: 0,
            timesStudied: 0,
            accuracy: 100,
            nextReview: iso(NOW - HOUR),
        };
        const stub = { ...fresh, counts: { studied: 0, misses: 0 } };
        expect(kinds(input({ stub }, past))).toEqual(["ankiNew"]);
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
