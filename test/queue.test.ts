/** The review queue watch: changes made elsewhere are followed by a quick check. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
    D,
    DAY0,
    H,
    nextOf,
    resetWorld,
    review,
    setup,
    stub,
    world,
} from "./fakes/world";

import { load } from "./load";

let t: Awaited<ReturnType<typeof load>>;
const NOW = new Date(2026, 11, 13, 10, 0).getTime();
const MINUTE = 60e3;

beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    resetWorld();
    t = await load();
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

/** Not due in Anki, nor on Bunpro. */
const parked = (gp: number) => ({
    gp,
    due: DAY0 + 3,
    next: NOW + 3 * D,
});
/** An item changed elsewhere: due on Bunpro this moment (lowered a stage), not in Anki. */
const lowered = (gp: number) => {
    Object.assign(review(gp), { streak: 2, next: NOW });
};
/** The hourly full check ran just now: the next automatic run is a quick one. */
const afterFull = () => world().gm.set("syncLastFull", Date.now());
/** An automatic run, as the minute timer makes it. */
const minute = (module = t) => module.syncDue({ quiet: true });
/** The items asked about (a check asks several times about each). */
const asked = () => [...new Set(world().hydrated)];
const isItemSearch = (query: string) => query.includes("ReviewableType");
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

describe("a problem of an item due on Bunpro but not in Anki", () => {
    it("is told once, though other items are checked every minute", async () => {
        setup([
            { gp: 480, due: DAY0 + 3, next: NOW - H, fsrs: true },
            { gp: 481, isDue: true, next: NOW - H },
        ]);
        afterFull();
        for (let i = 0; i < 3; i++) {
            await t.syncDue();
            later(MINUTE);
        }
        expect(
            world().notices.filter((n) => n.text.includes("gp480")),
        ).toHaveLength(1);
    });
});

describe("an item changed elsewhere", () => {
    it("is re-parked by the next quick check, without a full check", async () => {
        setup([parked(400), parked(401)]);
        lowered(400);
        afterFull();
        await minute();
        expect(asked()).toEqual([400]);
        expect(world().bunpro).toEqual([expect.stringMatching(/^set 4000 /)]);
        expect(nextOf(400)).toBeGreaterThan(NOW);
        expect(world().gm.get("syncLastFull")).toBe(NOW);
    });

    it("is found though the number of due items stays the same", async () => {
        setup([parked(410), parked(411)]);
        // Another item is due, which one of the changes will end.
        world().queueExtra.push({
            type: "GrammarPoint",
            id: 900,
            next: NOW - H,
        });
        afterFull();
        await minute();
        expect(asked()).toEqual([]);
        later(MINUTE);
        lowered(410); // one more due...
        world().queueExtra.length = 0; // ...and one less
        await minute();
        expect(asked()).toEqual([410]);
        expect(world().bunpro).toEqual([expect.stringMatching(/^set 4100 /)]);
    });

    it("is found when it comes due just by time passing, though Bunpro answers 304", async () => {
        setup([parked(420), parked(421)]);
        review(420).next = NOW + 30e3;
        afterFull();
        await minute();
        expect(world().queueReads).toBe(1);
        expect(world().searches.filter(isItemSearch)).toEqual([]);
        later(MINUTE);
        // 420 is due now, with the queue the same as before (304): the kept
        // copy says so. 421 is due in Anki now, which the quick check follows.
        stub(421).isDue = true;
        await minute();
        expect(world().queueReads).toBe(2);
        expect(asked()).toEqual([420, 421]);
        expect(world().bunpro).toEqual([
            expect.stringMatching(/^set 4200 /),
            expect.stringMatching(/^set 4210 /),
        ]);
        expect(nextOf(420)).toBeGreaterThan(Date.now());
    });

    it("asks Anki about no item when none is due on Bunpro", async () => {
        setup([parked(422)]);
        afterFull();
        await minute();
        expect(world().queueReads).toBe(1);
        expect(world().searches.filter(isItemSearch)).toEqual([]);
    });

    it("isn't hydrated again after its own re-park, which changes the queue", async () => {
        setup([parked(430)]);
        lowered(430);
        afterFull();
        await minute();
        expect(world().bunpro).toHaveLength(1);
        const hydrates = world().hydrated.length;
        // Not even a minute later: the kept queue is out of date, so it's read first.
        await minute();
        expect(world().queueReads).toBe(2);
        expect(world().hydrated).toHaveLength(hydrates);
        expect(world().bunpro).toHaveLength(1);
        later(MINUTE);
        await minute();
        expect(world().queueReads).toBe(3);
        expect(world().hydrated).toHaveLength(hydrates);
        expect(world().bunpro).toHaveLength(1);
    });

    it("doesn't make the next quick check read the queue again when the check wrote nothing", async () => {
        setup([parked(432)]);
        lowered(432);
        review(432).misses = 1; // mid-wrap-up: left alone though due on Bunpro
        afterFull();
        await minute();
        expect(world().bunpro).toEqual([]);
        expect(world().queueReads).toBe(1);
        await minute();
        expect(world().queueReads).toBe(1);
        expect(world().bunpro).toEqual([]);
    });

    it("makes the next quick check read the queue again after the script resets an item", async () => {
        setup([{ gp: 434, queue: 0, due: 1, streak: 6, next: NOW + 9 * D }]);
        afterFull();
        await minute();
        expect(review(434).streak).toBe(0);
        expect(world().gm.get("queueLastRead")).toBe(0);
    });

    it("isn't checked when it's due in Anki too: the quick check does that", async () => {
        setup([{ gp: 440, isDue: true, next: NOW - H }]);
        afterFull();
        await minute();
        // Once, by the quick check, not again by the targeted check.
        expect(asked()).toEqual([440]);
        expect(world().bunpro).toEqual([]);
    });

    it("isn't checked while its stub is in a (re)learning step, which Bunpro keeps due by design", async () => {
        setup([
            { ...parked(442), cardType: 3 },
            { ...parked(443), cardType: 1 },
            parked(444),
        ]);
        lowered(442);
        lowered(443);
        lowered(444);
        afterFull();
        await minute();
        expect(asked()).toEqual([444]);
        expect(world().bunpro).toEqual([expect.stringMatching(/^set 4440 /)]);
    });

    it("is checked when its stub is suspended or buried too", async () => {
        setup([
            { ...parked(445), queue: -1 },
            { ...parked(446), queue: -2 },
        ]);
        lowered(445);
        lowered(446);
        afterFull();
        await minute();
        expect(asked()).toEqual([445, 446]);
        expect(nextOf(445)).toBeGreaterThan(NOW);
        expect(nextOf(446)).toBeGreaterThan(NOW);
    });
});

describe("items due on Bunpro without a stub", () => {
    it("are left alone, also one of another type with a bridged item's ID", async () => {
        setup([parked(450)]);
        world().reviews.set(777, { ...review(450), id: 7770, next: NOW - H });
        world().queueExtra.push(
            { type: "Vocab", id: 450, next: NOW - H },
            { type: "Kanji", id: 451, next: NOW - H },
        );
        afterFull();
        await minute();
        expect(world().queueReads).toBe(1);
        expect(asked()).toEqual([]);
        expect(world().bunpro).toEqual([]);
    });
});

describe("a long queue", () => {
    /** Entries for items with no stub, all due. */
    const dueEntries = (count: number) =>
        Array.from({ length: count }, (_, i) => ({
            type: "GrammarPoint",
            id: 1000 + i,
            next: NOW,
        }));

    it("that is all due is read as it is: no full check, what lies beyond waits for the hourly one", async () => {
        setup([parked(460), parked(461), parked(462)]);
        lowered(460);
        lowered(462);
        // 499 more before them, so the 500 listed end with 460.
        world().queueExtra.push(
            ...dueEntries(499).map((e) => ({ ...e, next: NOW - H })),
        );
        world().gm.set("syncLastFull", NOW - 30 * MINUTE);
        await minute();
        expect(world().gm.get("syncLastFull")).toBe(NOW - 30 * MINUTE);
        expect(asked()).toEqual([460]);
        expect(world().bunpro).toEqual([expect.stringMatching(/^set 4600 /)]);
        expect(review(462).streak).toBe(2);
    });

    it("is looked up in several searches when many stubs are due", async () => {
        const gps = Array.from({ length: 51 }, (_, i) => 500 + i);
        setup(gps.map(parked));
        for (const gp of gps) lowered(gp);
        afterFull();
        await minute();
        expect(asked()).toEqual(gps);
        expect(world().bunpro).toHaveLength(51);
    });
});

describe("a reply in an unknown format", () => {
    it("is reported once, whatever it changes into, and left to the hourly full check", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        setup([parked(470)]);
        lowered(470);
        world().queueReply = { not: "a queue" };
        world().gm.set("syncLastFull", NOW - 30 * MINUTE);
        await minute();
        expect(world().gm.get("syncLastFull")).toBe(NOW - 30 * MINUTE);
        expect(world().bunpro).toEqual([]);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn).toHaveBeenCalledWith(
            expect.stringContaining("review queue"),
        );
        // Changed again (a new ETag) but still unreadable: not reported again.
        later(MINUTE);
        world().queueReply = { still: "not a queue" };
        await minute();
        expect(world().queueReads).toBe(2);
        expect(warn).toHaveBeenCalledTimes(1);
        // Never kept: no ETag to send, so it's read in full each time.
        expect(world().gm.has("queueCache")).toBe(false);
    });

    it("leaves the kept queue in use", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        setup([parked(472)]);
        review(472).next = NOW + 30e3;
        afterFull();
        await minute();
        later(MINUTE);
        world().queueReply = { not: "a queue" };
        await minute();
        expect(world().bunpro).toEqual([expect.stringMatching(/^set 4720 /)]);
    });

    it("is reported again if it comes back after a good reply", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        setup([parked(471)]);
        afterFull();
        world().queueReply = {};
        await minute();
        later(MINUTE);
        world().queueReply = undefined;
        await minute();
        later(MINUTE);
        world().queueReply = {};
        await minute();
        expect(warn).toHaveBeenCalledTimes(2);
    });
});

describe("a queue that can't be read", () => {
    it("doesn't stop the quick check, and is reported once", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        setup([{ gp: 475, isDue: true, next: NOW + D }]);
        afterFull();
        world().failPaths.set("/user_stats/review_queue", 404);
        await minute();
        // Rule 1 still ran.
        expect(review(475).next).toBeLessThanOrEqual(NOW);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn).toHaveBeenCalledWith(
            expect.stringContaining("review queue"),
        );
        later(MINUTE);
        await minute();
        expect(warn).toHaveBeenCalledTimes(1);
    });

    it("is reported again when the problem changes", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        setup([parked(476)]);
        afterFull();
        world().failPaths.set("/user_stats/review_queue", 404);
        await minute();
        later(MINUTE);
        world().failPaths.set("/user_stats/review_queue", 500);
        await minute();
        expect(warn).toHaveBeenCalledTimes(2);
        // Read again once it works.
        later(MINUTE);
        world().failPaths.clear();
        lowered(476);
        await minute();
        expect(world().bunpro).toEqual([expect.stringMatching(/^set 4760 /)]);
    });
});

describe("reading the queue", () => {
    it("is done once a minute by all tabs together, which all use the queue kept", async () => {
        const other = await load();
        setup([parked(480)]);
        review(480).next = NOW + 30e3;
        afterFull();
        await minute();
        expect(world().bunpro).toEqual([]);
        // 480 comes due: the other tab doesn't read, but sees it in the kept copy.
        vi.setSystemTime(NOW + 40e3);
        await minute(other);
        expect(world().queueReads).toBe(1);
        expect(world().bunpro).toEqual([expect.stringMatching(/^set 4800 /)]);
        vi.setSystemTime(NOW);
        later(MINUTE);
        await minute(other);
        expect(world().queueReads).toBe(2);
    });

    it("is done again after 50 seconds, not before", async () => {
        setup([parked(481)]);
        afterFull();
        world().gm.set("queueLastRead", NOW - 49_999);
        await minute();
        expect(world().queueReads).toBe(0);
        world().gm.set("queueLastRead", NOW - 50_000);
        await minute();
        expect(world().queueReads).toBe(1);
    });

    it("keeps the queue with Bunpro's ETag for other tabs and later page loads", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        setup([parked(482)]);
        review(482).next = NOW + 30e3;
        afterFull();
        await minute();
        const kept = world().gm.get("queueCache");
        expect(kept).toMatchObject({
            entries: [
                { type: "GrammarPoint", id: 482, nextReview: NOW + 30e3 },
            ],
        });
        expect(JSON.stringify(kept)).toMatch(/"etag":"W\/\\"/);
        expect(warn).not.toHaveBeenCalled();
        // A page load later: Bunpro says 304, the kept copy has the item due.
        later(MINUTE);
        const reloaded = await load();
        await minute(reloaded);
        expect(world().queueReads).toBe(2);
        expect(asked()).toEqual([482]);
    });

    it("is left out of full, manual and page-action checks", async () => {
        setup([parked(483)]);
        await t.full();
        await t.syncAfterAction([review(483).id]);
        await t.syncAfterAction(null);
        expect(world().queueReads).toBe(0);
    });

    it("is tried again when Anki couldn't be asked", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        setup([parked(484)]);
        lowered(484);
        afterFull();
        world().ankiDown = true;
        await minute();
        expect(warn).toHaveBeenCalled();
        expect(world().bunpro).toEqual([]);
        // The queue is kept though the check failed.
        expect(world().gm.has("queueCache")).toBe(true);
        world().ankiDown = false;
        later(MINUTE);
        await minute();
        expect(world().bunpro).toEqual([expect.stringMatching(/^set 4840 /)]);
    });
});

describe("the debug line's queue", () => {
    it("says whether the queue was read, unchanged, kept or unreadable", async () => {
        const debug = vi.spyOn(console, "debug").mockImplementation(() => {});
        vi.spyOn(console, "warn").mockImplementation(() => {});
        setup([parked(499)]);
        afterFull();
        const queueOf = async () => {
            debug.mockClear();
            await minute();
            const line = debug.mock.calls
                .map(([text]) => String(text))
                .find((text) => text.startsWith("[bunpro-fsrs] check "));
            return /queue (.*), 0 due/.exec(line ?? "")?.[1];
        };
        expect(await queueOf()).toBe("read");
        later(10e3);
        expect(await queueOf()).toBe("kept (read 10 s ago)");
        later(MINUTE);
        expect(await queueOf()).toBe("read (unchanged)");
        later(MINUTE);
        world().failPaths.set("/user_stats/review_queue", 404);
        expect(await queueOf()).toBe("read failed");
    });
});
