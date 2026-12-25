/** What the Log is told when automatic syncs fail. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
    D,
    DAY0,
    H,
    queueJustRead,
    resetWorld,
    setup,
    world,
} from "./fakes/world";

import { load } from "./load";

const NOW = new Date(2026, 11, 13, 10, 0).getTime();
const MINUTE = 60e3;
const HYDRATE = "/reviews/hydrate_reviewables";

const BAD_FORMAT =
    "Syncing stopped: Bunpro's review data has an unexpected format. The script may need an update: Bunpro seems to have changed. Until then Bunpro keeps its own schedule.";
const NOT_FOUND = `Syncing stopped: Bunpro ${HYDRATE} responded 404. The script may need an update: Bunpro seems to have changed. Until then Bunpro keeps its own schedule.`;
const UNAVAILABLE = `Syncing has failed for over an hour: Bunpro ${HYDRATE} responded 503. It's tried again every minute.`;

let t: Awaited<ReturnType<typeof load>>;
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    resetWorld();
    setup([{ gp: 1, due: DAY0 + 3, next: NOW + 3 * D }]);
    t = await load();
});
afterEach(async () => {
    // A sync that failed at Bunpro may leave its lookup of Anki's day running:
    // it would use up what the next test has Anki answer.
    const { ankiDay } = await import("@/anki/stubs");
    await ankiDay().catch(() => null);
    vi.useRealTimers();
    vi.restoreAllMocks();
    Object.assign(document, { cookie: "frontend_api_token=test" });
});

/** The Log's entries about failed syncs. */
const told = () =>
    world()
        .notices.filter((n) => /^(Syncing|Couldn't sync)/.test(n.text))
        .map((n) => `${n.kind}: ${n.text}`);

/** An automatic run this long after the start. */
function runAt(after: number) {
    vi.setSystemTime(NOW + after);
    return t.syncDue();
}

/** A full check gets through, so the next one is due an hour later. */
async function passAt(after: number) {
    world().failPaths.clear();
    world().hydrateReply = undefined;
    await runAt(after);
    expect(t.lastFullSyncAt.load()).toBe(NOW + after);
}

describe("Bunpro changed", () => {
    it("is told at once, once for all tabs, and again after a full check got through", async () => {
        world().hydrateReply = "nonsense";
        await runAt(0);
        expect(told()).toEqual([`error: ${BAD_FORMAT}`]);
        await runAt(MINUTE);
        t = await load();
        await runAt(2 * MINUTE);
        await runAt(2 * H);
        expect(told()).toHaveLength(1);
        expect(warn).toHaveBeenCalledTimes(4);

        await passAt(3 * H);
        world().hydrateReply = "nonsense";
        await runAt(5 * H);
        expect(told()).toEqual([
            `error: ${BAD_FORMAT}`,
            `error: ${BAD_FORMAT}`,
        ]);
    });

    it("is told at once for a 404", async () => {
        world().failPaths.set(HYDRATE, 404);
        await runAt(0);
        await runAt(2 * H);
        expect(told()).toEqual([`error: ${NOT_FOUND}`]);
    });

    it("is told for an account reply in another format", async () => {
        world().userReply = { user: "nonsense" };
        await runAt(0);
        expect(told()).toEqual([
            "error: Syncing stopped: Bunpro's account data has an unexpected format. The script may need an update: Bunpro seems to have changed. Until then Bunpro keeps its own schedule.",
        ]);
    });

    it("is told after a failure that was already told", async () => {
        world().failPaths.set(HYDRATE, 503);
        await runAt(0);
        await runAt(H);
        await runAt(H + 1);
        world().failPaths.clear();
        world().hydrateReply = "nonsense";
        await runAt(H + MINUTE);
        await runAt(H + 2 * MINUTE);
        world().hydrateReply = undefined;
        world().failPaths.set(HYDRATE, 503);
        await runAt(3 * H);
        expect(told()).toEqual([
            `warn: ${UNAVAILABLE}`,
            `error: ${BAD_FORMAT}`,
        ]);
    });

    it("is told by a check of named items", async () => {
        world().failPaths.set(HYDRATE, 404);
        t.lastFullSyncAt.save(NOW);
        await t.syncDue({ only: [10] });
        expect(told()).toEqual([`error: ${NOT_FOUND}`]);
    });

    it("is told by the check before a session", async () => {
        setup([{ gp: 1, isDue: true, next: NOW + D }]);
        world().failPaths.set(HYDRATE, 404);
        t.lastFullSyncAt.save(NOW);
        queueJustRead();
        await t.syncDue({ beforeSession: true });
        expect(told()).toEqual([`error: ${NOT_FOUND}`]);
    });

    it("is told again for a new link", async () => {
        world().failPaths.set(HYDRATE, 404);
        await runAt(0);
        const link = t.loadLink();
        if (!link) throw new Error("not linked");
        t.saveLink(link);
        await runAt(MINUTE);
        expect(told()).toHaveLength(2);
    });
});

describe("a failure that may pass", () => {
    it("is told once, after more than an hour", async () => {
        world().failPaths.set(HYDRATE, 503);
        await runAt(0);
        await runAt(MINUTE);
        await runAt(H);
        expect(told()).toEqual([]);
        await runAt(H + 1);
        await runAt(3 * H);
        expect(told()).toEqual([`warn: ${UNAVAILABLE}`]);
    });

    it("starts its hour over after a long break between two failures", async () => {
        world().failPaths.set(HYDRATE, 503);
        await runAt(0);
        // The computer slept.
        await runAt(9 * H);
        await runAt(10 * H);
        expect(told()).toEqual([]);
        await runAt(10 * H + 1);
        expect(told()).toEqual([`warn: ${UNAVAILABLE}`]);
        await runAt(20 * H);
        await runAt(21 * H);
        await runAt(21 * H + 1);
        expect(told()).toHaveLength(1);
    });

    it("includes AnkiConnect's errors", async () => {
        const busy = () => {
            world().before.findCards = () => {
                throw new Error("busy");
            };
        };
        busy();
        await runAt(0);
        busy();
        await runAt(H);
        busy();
        await runAt(H + 1);
        expect(told()).toEqual([
            "warn: Syncing has failed for over an hour: AnkiConnect findCards: busy. It's tried again every minute.",
        ]);
    });

    it("isn't ended by a quick check that asks Bunpro nothing", async () => {
        world().failPaths.set(HYDRATE, 503);
        await runAt(0);
        const quickAt = async (after: number) => {
            vi.setSystemTime(NOW + after);
            const lastFull = t.lastFullSyncAt.load();
            await t.quick();
            t.lastFullSyncAt.save(lastFull);
        };
        await quickAt(H / 2);
        await runAt(H);
        await runAt(H + 1);
        expect(told()).toEqual([`warn: ${UNAVAILABLE}`]);
        await quickAt(H + MINUTE);
        await runAt(3 * H);
        expect(told()).toHaveLength(1);
    });
});

describe("not told", () => {
    it.each([
        [
            "Bunpro says they're signed out",
            () => world().failPaths.set(HYDRATE, 401),
        ],
        ["there's no token", () => Object.assign(document, { cookie: "" })],
        ["Anki can't be reached", () => (world().ankiDown = true)],
    ])("when %s", async (_, fail) => {
        fail();
        await runAt(0);
        await runAt(2 * H);
        expect(told()).toEqual([]);
        expect(t.syncFailure.load()).toBeNull();
        expect(warn).toHaveBeenCalledTimes(2);
    });

    it("so a failure after Anki is back counts from its own start", async () => {
        world().ankiDown = true;
        await runAt(0);
        world().ankiDown = false;
        world().failPaths.set(HYDRATE, 503);
        await runAt(3 * H);
        await runAt(4 * H);
        expect(told()).toEqual([]);
        await runAt(4 * H + 1);
        expect(told()).toEqual([`warn: ${UNAVAILABLE}`]);
    });
});

describe("a manual sync", () => {
    it.each([404, 503])(
        "tells a %i, and automatic runs don't repeat it",
        async (status) => {
            world().failPaths.set(HYDRATE, status);
            await t.full();
            await runAt(2 * H);
            expect(told()).toEqual([
                `error: Couldn't sync: Bunpro ${HYDRATE} responded ${status}`,
            ]);
        },
    );

    it("leaves a change still to be told after a failure that may pass", async () => {
        world().failPaths.set(HYDRATE, 503);
        await t.full();
        world().failPaths.set(HYDRATE, 404);
        await runAt(MINUTE);
        expect(told()).toHaveLength(2);
        expect(told()[1]).toBe(`error: ${NOT_FOUND}`);
    });
});
