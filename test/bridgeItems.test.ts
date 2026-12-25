/** Bridging and unbridging as the panels do it: under the forwarding lock, and into the Log. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
    DAY0,
    dayStart,
    holdAnki,
    resetWorld,
    review,
    setup,
    stub,
    world,
} from "./fakes/world";
import { when } from "@/util";
import { load } from "./load";

const NOW = new Date(2026, 11, 13, 10, 0).getTime();
const D = 86400e3;

let t: Awaited<ReturnType<typeof load>>;
let st: typeof import("@/anki/stubs");
let items: typeof import("@/bridge/bridgeItems");

beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    resetWorld();
    t = await load();
    st = await import("@/anki/stubs");
    items = await import("@/bridge/bridgeItems");
});
afterEach(() => {
    vi.useRealTimers();
});

const link = () => {
    const link = t.loadLink();
    if (!link) throw new Error("not linked");
    return link;
};

/**
 * Reviews for gp1…, without stubs, and the entries to bridge them with; the
 * items `bridged` have a review and a stub already.
 */
function unbridged(
    n: number,
    next: (gp: number) => number = () => NOW + 2 * D,
    bridged: number[] = [],
) {
    const gps = Array.from({ length: n }, (_, i) => i + 1);
    setup([...gps, ...bridged].map((gp) => ({ gp, next: next(gp) })));
    for (const gp of gps) world().stubs.delete(gp * 100);
    return gps.map((gp) => {
        const review = {
            id: gp * 10,
            item: { type: "GrammarPoint" as const, id: gp },
            streak: 5,
            nextReview: new Date(next(gp)).toISOString(),
            timesStudied: 10,
            accuracy: 90,
            updatedAt: null,
            startedAt: null,
            pendingMisses: 0,
            recurringMastered: false,
            fsrs: false,
        };
        return {
            item: {
                type: "GrammarPoint" as const,
                id: gp,
                title: `gp${gp}`,
                slug: `s${gp}`,
            },
            review,
            plan: st.planStub(
                review,
                {},
                // Anki's next day starts at 4 AM.
                { nextDayAt: NOW + 18 * 3600e3, number: DAY0 },
                1,
                "later",
                NOW,
            ),
        };
    });
}

const GP1 = { type: "GrammarPoint" as const, id: 1 };

const only = <T>(list: T[]) => {
    const [x] = list;
    if (x === undefined) throw new Error("nothing");
    return x;
};

/** Gives an unlocked sync the time to get as far as it can. */
const aWhile = () => new Promise((resolve) => setTimeout(resolve, 200));

const bridging = {
    "one item": () => items.bridgeItem(link(), only(unbridged(1))),
    "a deck": () => items.bridgeDeck(link(), "N5", unbridged(2), () => {}),
};

describe.each(Object.entries(bridging))(
    "a sync while bridging %s",
    (_, bridge) => {
        it("doesn't take a stub not scheduled yet for a reset one", async () => {
            const due = holdAnki("setDueDate");
            const done = bridge();
            await due.asked;
            // Reads the cards while they're new; asks for their history
            // only after they got one.
            const history = holdAnki("getReviewsOfCards");
            const sync = t.full();
            await Promise.race([history.asked, aWhile()]);
            due.release();
            await done;
            history.release();
            await sync;
            expect(world().bunpro).toEqual([]);
        });

        it("doesn't report it as never scheduled", async () => {
            const due = holdAnki("setDueDate");
            const done = bridge();
            await due.asked;
            const sync = t.full();
            await Promise.race([sync, aWhile()]);
            due.release();
            await done;
            const reports = await sync;
            expect(reports.map((r) => r.text).join()).not.toContain(
                "never scheduled",
            );
        });
    },
);

describe("a card read as new by a sync in another browser", () => {
    /** Runs `act` after the sync read the cards, as a browser not sharing the lock would. */
    async function meanwhile(act: () => void) {
        setup([{ gp: 1, next: NOW + 2 * D, queue: 0, counts: "10/1" }]);
        world().before.getReviewsOfCards = () => {
            act();
        };
        return (await t.full()).map((r) => r.text).join();
    }

    it("isn't taken for reset if it's scheduled by now", async () => {
        const report = await meanwhile(() =>
            Object.assign(stub(1), { queue: 2, cardType: 2 }),
        );
        expect(world().bunpro).toEqual([]);
        expect(world().anki).toEqual([]);
        expect(report).not.toContain("removed");
        expect(report).toContain("Nothing to change");
    });

    it("changes nothing if it's deleted by now", async () => {
        const report = await meanwhile(() => world().stubs.clear());
        expect(world().bunpro).toEqual([]);
        expect(world().anki).toEqual([]);
        expect(report).not.toContain("removed");
        expect(report).toContain("Nothing to change");
    });

    it("is removed from reviews if it's still new", async () => {
        const report = await meanwhile(() => {});
        expect(world().bunpro).toEqual(["remove 10"]);
        expect(report).toContain("removed from Bunpro reviews");
    });
});

describe("bridging mastered items", () => {
    /** Forty Master items never due again on Bunpro, and a Master+ one (41). */
    function mastered() {
        const entries = unbridged(41);
        const day = { nextDayAt: NOW + 18 * 3600e3, number: DAY0 };
        for (const entry of entries) {
            const next = NOW + (entry.item.id === 41 ? 240 : 7000) * D;
            review(entry.item.id).streak = 12;
            review(entry.item.id).next = next;
            entry.review = {
                ...entry.review,
                streak: 12,
                nextReview: new Date(next).toISOString(),
            };
            entry.plan = st.planStub(entry.review, {}, day, 1, "later", NOW);
        }
        return entries;
    }

    it("spreads their due days with one request, keeping their interval", async () => {
        await items.bridgeDeck(link(), "N5", mastered(), () => {});
        const days = Array.from({ length: 40 }, (_, i) => stub(i + 1).due);
        for (const due of days) {
            expect(due).toBeGreaterThanOrEqual(DAY0 + 692);
            expect(due).toBeLessThanOrEqual(DAY0 + 768);
        }
        expect(new Set(days).size).toBeGreaterThan(1);
        expect(stub(41).due).toBe(DAY0 + 240);
        for (let gp = 1; gp <= 41; gp++) expect(stub(gp).goodIvl).toBe(730);
        expect(world().anki.filter((l) => l.startsWith("due"))).toEqual([
            expect.stringMatching(/ in 692-768$/),
            expect.stringMatching(/^due 4100 in 240$/),
        ]);
    });

    it.each(["later", "earlier"] as const)(
        "leaves them where they are on the next full sync, under %s",
        async (rule) => {
            t.stageRule.save(rule);
            await items.bridgeDeck(link(), "N5", mastered(), () => {});
            await t.full();
            expect(world().bunpro).toEqual([]);
        },
    );
});

describe("bridging a big deck", () => {
    it("creates them in batches of 50, one due date request per day count", async () => {
        const at = (day: number) => new Date(2026, 11, day, 9).getTime();
        const entries = unbridged(51, (gp) => at(14 + ((gp - 1) % 2)));
        const progress: number[][] = [];
        const result = await items.bridgeDeck(
            link(),
            "N5",
            entries,
            (done, total) => progress.push([done, total]),
        );
        expect(result).toEqual({ text: "Bridged 51 items.", failed: [] });
        expect(world().anki.filter((l) => l.startsWith("delete"))).toEqual([]);
        expect(progress).toEqual([
            [0, 51],
            [50, 51],
            [51, 51],
        ]);
        expect(world().anki.filter((l) => l.startsWith("due"))).toHaveLength(3);
        expect(stub(2)).toMatchObject({ queue: 2, due: DAY0 + 2, goodIvl: 4 });
        expect(world().anki).toContain("values 5100 4,2500,10,1");
    });

    it("lets a waiting answer and a sync in between two batches", async () => {
        const entries = unbridged(51, undefined, [60]);
        const first = holdAnki("setDueDate");
        const done = items.bridgeDeck(link(), "N5", entries, () => {});
        await first.asked;
        const second = holdAnki("addNote");
        t.forwardAnswer({ reviewId: 600, correct: true, at: NOW, token: "t" });
        let synced = false;
        const sync = t.full().then(() => (synced = true));
        await aWhile();
        expect(world().anki).not.toContain("answer 6000 3");
        first.release();
        await second.asked;
        expect(world().anki).toContain("answer 6000 3");
        expect(synced).toBe(true);
        second.release();
        await done;
        await sync;
    });

    it("releases the lock after a batch that throws", async () => {
        const entries = unbridged(1);
        world().before.cardsInfo = () => {
            throw new Error("collection closed");
        };
        await expect(
            items.bridgeDeck(link(), "N5", entries, () => {}),
        ).rejects.toThrow("collection closed");
        await items.bridgeItem(link(), only(entries));
        expect(world().stubs.size).toBe(1);
    });

    it.each([
        [
            1,
            "Bridged 2 items. 1 was already bridged.",
            "N5: bridged 2 items, 1 was already bridged.",
        ],
        [
            2,
            "Bridged 1 item. 2 were already bridged.",
            "N5: bridged 1 item, 2 were already bridged.",
        ],
        [
            3,
            "Bridged 0 items. 3 were already bridged.",
            "N5: bridged 0 items, 3 were already bridged.",
        ],
    ])(
        "leaves out %i bridged since the deck was read",
        async (made, text, logged) => {
            const entries = unbridged(3);
            for (const entry of entries.slice(0, made))
                await items.bridgeItem(link(), entry);
            world().anki.length = 0;
            const result = await items.bridgeDeck(
                link(),
                "N5",
                entries,
                () => {},
            );
            expect(result.text).toBe(text);
            expect(
                world().anki.filter((l) => l.startsWith("add")),
            ).toHaveLength(3 - made);
            // The items bridged one by one before, then the deck: one entry.
            expect(world().notices.at(-1)).toEqual({
                kind: "ok",
                text: logged,
                // No new stubs, no statistics.
                ...(made < 3 ? { stats: expect.any(Array) as unknown } : {}),
            });
            expect(world().notices).toHaveLength(made + 1);
        },
    );
});

describe("the Log", () => {
    const notices = () => world().notices;

    it("says one item was bridged, and unbridged", async () => {
        await items.bridgeItem(link(), only(unbridged(1)));
        await items.unbridgeItem("gp1", {
            noteId: 101,
            reviewId: 10,
            item: GP1,
        });
        expect(notices()).toEqual([
            {
                kind: "ok",
                stats: expect.any(Array) as unknown,
                text: `gp1: bridged at stage 5, due in Anki ${when(dayStart(DAY0 + 2))}, interval 4 d. Reason: you bridged it.`,
            },
            {
                kind: "ok",
                stats: expect.any(Array) as unknown,
                text: `gp1: unbridged at stage 5, was due in Anki ${when(dayStart(DAY0 + 2))}, interval 4 d. Reason: you unbridged it.`,
            },
        ]);
    });

    it("says how many of a deck were unbridged", async () => {
        await items.unbridge("N5", [{ noteId: 101, reviewId: 10, item: GP1 }]);
        expect(world().notices).toEqual([
            {
                kind: "ok",
                stats: expect.any(Array) as unknown,
                text: "N5: unbridged 1 item.",
            },
        ]);
    });

    it("has a failure to bridge one item", async () => {
        const entry = only(unbridged(1));
        world().before.addNote = () => {
            throw new Error("cannot create note");
        };
        await expect(items.bridgeItem(link(), entry)).rejects.toThrow();
        expect(notices()).toEqual([
            {
                kind: "error",
                stats: expect.any(Array) as unknown,
                text: "gp1: not bridged. Reason: Couldn't create the stub: Anki didn't add the note.",
            },
        ]);
    });

    it("has a failure to unbridge", async () => {
        world().before.deleteNotes = () => {
            throw new Error("busy");
        };
        await expect(
            items.unbridge("N5", [{ noteId: 101, reviewId: 10, item: GP1 }]),
        ).rejects.toThrow("busy");
        expect(notices()).toEqual([
            {
                kind: "error",
                stats: expect.any(Array) as unknown,
                text: "N5: not unbridged. Reason: AnkiConnect deleteNotes: busy.",
            },
        ]);
    });

    it("names each item of a deck that failed, with its reason", async () => {
        world().before.setSpecificValueOfCard = () => [false];
        const entries = unbridged(5);
        world().before.setDueDate = () => [false];
        await items.bridgeDeck(link(), "N5", entries, () => {});
        expect(notices()).toEqual([
            ...[1, 2, 3, 4, 5].map((gp) => ({
                kind: "warn",
                stats: expect.any(Array) as unknown,
                text: `gp${gp}: not bridged. Reason: its scheduling didn't stick.`,
            })),
            {
                kind: "ok",
                text: "N5: bridged 0 items.",
            },
        ]);
    });

    it("says how many were bridged before a deck stopped", async () => {
        const entries = unbridged(51);
        await expect(
            items.bridgeDeck(link(), "N5", entries, (done) => {
                if (done === 50)
                    world().before.cardsInfo = () => {
                        throw new Error("collection closed");
                    };
            }),
        ).rejects.toThrow("collection closed");
        expect(notices()).toEqual([
            {
                kind: "error",
                stats: expect.any(Array) as unknown,
                text: "N5: bridging stopped after 50 items: AnkiConnect cardsInfo: collection closed",
            },
        ]);
    });
});
