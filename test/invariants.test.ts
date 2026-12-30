/**
 * docs/invariants.md, checked by brute force: every mix of the states below goes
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

// Each takes about 6 s alone, but over 20 s on a busy, throttled CPU.
vi.setConfig({ testTimeout: 60_000 });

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
    const due = isDue && !dueOnBunpro ? ["4"] : [];
    // Rules 5 and 6 don't apply mid-wrap-up.
    if (cardType !== 2 || (review(gp).misses ?? 0) > 0) return due;
    // A due item is below Master at most: nothing above it to lower from.
    const stage = stageFor(goodIvl, modifier, rule);
    const wanted = isDue ? Math.min(11, stage) : stage;
    return [
        ...due,
        ...(!isDue && dueOnBunpro ? ["5"] : []),
        ...(streak === wanted ? [] : [`6: ${streak}, not ${wanted}`]),
    ];
}

/**
 * Midday, and around Bunpro's 3:00 and Anki's 4:00, with some interval modifiers
 * and both of Bunpro's Review Queueing Timings.
 */
const RUNS = [
    ["later", 1, "10:00", "daily"],
    ["later", 1, "02:30", "hourly"],
    ["later", 0.5, "10:00", "daily"],
    ["earlier", 1, "10:00", "daily"],
    ["earlier", 1.35, "03:30", "hourly"],
    ["earlier", 1.35, "10:00", "daily"],
] as const;

it.each(RUNS)(
    "the rules hold after one full sync (%s, x%d, %s, %s)",
    async (rule, modifier, time, rounding) => {
        const now = new Date(`2026-12-13T${time}`).getTime();
        vi.useFakeTimers({ toFake: ["Date"], now });
        vi.spyOn(console, "log").mockImplementation(() => {});
        vi.spyOn(console, "debug").mockImplementation(() => {});
        resetWorld();
        world().modifiers = { grammar: modifier, vocab: modifier };
        world().rounding = rounding;
        const t = await load();
        t.stageRule.save(rule);

        const items: ItemSpec[] = [];
        const add = (item: Omit<ItemSpec, "gp">) =>
            items.push({ ...item, gp: items.length + 1 });
        for (const card of CARDS)
            for (const goodIvl of card.cardType === 2 ? INTERVALS : [5]) {
                const item = { ...card, goodIvl };
                add({ ...item, streak: 0, next: null, removed: true });
                add({ ...item, streak: 0, next: null });
                for (const streak of STAGES)
                    for (const next of [now - H, now + 3 * D]) {
                        add({ ...item, streak, next });
                        // Mid-wrap-up too: rule 6 doesn't apply, so one
                        // interval does for all.
                        if (goodIvl === 5 || goodIvl === 13)
                            add({ ...item, streak, next, misses: 1 });
                    }
            }
        setup(items);
        // Anki heard those misses: ones it lacks would change the cards.
        for (const { gp, misses } of items)
            if (misses)
                world().reviewLog.push({ cardId: gp * 100, id: now, ease: 1 });

        await t.full();
        const wrong = items.flatMap((item) => {
            const rules = broken(item.gp, modifier, rule);
            return rules.length > 0 ? [{ rules, ...item }] : [];
        });
        expect(wrong.slice(0, 5)).toEqual([]);

        // In step now: another sync has nothing to change.
        world().bunpro.length = 0;
        await t.full();
        expect(world().bunpro).toEqual([]);
    },
);
