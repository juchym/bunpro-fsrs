/**
 * INVARIANTS.md, checked by brute force: every mix of the states below goes
 * through one full sync, and the rules must hold afterwards. The rules are
 * worked out here on their own, not with the script's code. Rule 3 (answers)
 * is left to the other tests.
 */
import { afterEach, expect, it, vi } from "vitest";

import {
    D,
    H,
    type ItemSpec,
    resetWorld,
    review,
    setup,
    stub,
    world,
} from "./fakes/world";
import { load } from "./load";

/** Bunpro's stage intervals in days, stages 0 to 12. */
const STAGE_DAYS = [0, 1 / 6, 1 / 3, 1, 2, 4, 8, 12, 24, 48, 96, 176, 730];
const STAGES = STAGE_DAYS.map((_, stage) => stage);

/** On both sides of the stages' intervals, and past the longest. */
const INTERVALS = [1, 2, 3, 12, 13, 176, 177, 2000];

/** Anki's card states: type (0 new, 1 learning, 2 review, 3 relearning) and queue. */
const CARDS = [
    { cardType: 0, queue: 0, isDue: false },
    { cardType: 0, queue: -1, isDue: false },
    { cardType: 1, queue: 1, isDue: true },
    { cardType: 1, queue: 1, isDue: false },
    { cardType: 2, queue: 2, isDue: true },
    { cardType: 2, queue: 2, isDue: false },
    { cardType: 2, queue: -1, isDue: false },
    { cardType: 2, queue: -2, isDue: false },
    { cardType: 3, queue: 1, isDue: true },
    { cardType: 3, queue: 1, isDue: false },
    { cardType: 3, queue: -1, isDue: false },
];

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

/** Rule 6: the stage for Anki's interval. */
function stageFor(days: number, modifier: number, rule: string): number {
    const real = STAGES.slice(1);
    const length = (stage: number) => (STAGE_DAYS[stage] ?? 0) * modifier;
    return rule === "later"
        ? Math.min(12, ...real.filter((s) => length(s) >= days))
        : Math.max(1, ...real.filter((s) => length(s) <= days));
}

/** The rules the item breaks now, besides 3. */
function broken(gp: number, modifier: number, rule: string): string[] {
    const { cardType, isDue, goodIvl } = stub(gp);
    const { removed, next, streak } = review(gp);
    const dueOnBunpro = next !== null && next <= Date.now();
    if (cardType === 0) return removed ? [] : ["2"];
    if (removed) return ["1"];
    if (isDue) return dueOnBunpro ? [] : ["4"];
    if (cardType !== 2) return [];
    const wanted = stageFor(goodIvl, modifier, rule);
    return [
        ...(dueOnBunpro ? ["5"] : []),
        ...(streak === wanted ? [] : [`6: ${streak}, not ${wanted}`]),
    ];
}

/**
 * The keepStage switch: a review card due in Anki and not on Bunpro ends at
 * rule 6's stage, below Master at most. Judged by the item before the sync.
 */
function notKept(item: ItemSpec, modifier: number, rule: string): string[] {
    const { gp, cardType, isDue, removed, next, goodIvl = 0 } = item;
    const notDue = next === null || next > Date.now();
    if (cardType !== 2 || !isDue || removed || !notDue) return [];
    const wanted = Math.min(11, stageFor(goodIvl, modifier, rule));
    const { streak } = review(gp);
    return streak === wanted ? [] : [`kept: ${streak}, not ${wanted}`];
}

/**
 * Midday, and around Bunpro's 3:00 and Anki's 4:00, with some interval
 * modifiers; the last is the keepStage switch.
 */
const RUNS = [
    ["later", 1, "10:00", false],
    ["later", 1, "02:30", false],
    ["later", 0.5, "10:00", false],
    ["earlier", 1, "10:00", false],
    ["earlier", 1.35, "03:30", false],
    ["later", 1, "10:00", true],
    ["earlier", 1.35, "10:00", true],
] as const;

it.each(RUNS)(
    "the rules hold after one full sync (%s, x%d, %s, keep stage: %s)",
    async (rule, modifier, time, keep) => {
        const now = new Date(`2026-12-13T${time}`).getTime();
        vi.useFakeTimers({ toFake: ["Date"], now });
        vi.spyOn(console, "log").mockImplementation(() => {});
        vi.spyOn(console, "debug").mockImplementation(() => {});
        resetWorld();
        world().modifiers = { grammar: modifier, vocab: modifier };
        const t = await load();
        t.stageRule.save(rule);
        t.keepStage.save(keep);

        const items: ItemSpec[] = [];
        const add = (item: Omit<ItemSpec, "gp">) =>
            items.push({ ...item, gp: items.length + 1 });
        for (const card of CARDS)
            for (const goodIvl of card.cardType === 2 ? INTERVALS : [5]) {
                const item = { ...card, goodIvl };
                add({ ...item, streak: 0, next: null, removed: true });
                add({ ...item, streak: 0, next: null });
                for (const streak of STAGES)
                    for (const next of [now - H, now + 3 * D])
                        add({ ...item, streak, next });
            }
        setup(items);

        await t.full();
        const wrong = items.flatMap((item) => {
            const rules = [
                ...broken(item.gp, modifier, rule),
                ...(keep ? notKept(item, modifier, rule) : []),
            ];
            return rules.length > 0 ? [{ rules, ...item }] : [];
        });
        expect(wrong.slice(0, 5)).toEqual([]);

        // In step now: another sync has nothing to change.
        world().bunpro.length = 0;
        await t.full();
        expect(world().bunpro).toEqual([]);
    },
);
