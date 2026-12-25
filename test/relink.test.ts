/** A newly linked deck: synced whole at once, keeping nothing of the old link's syncing. */
import {
    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    type MockInstance,
    vi,
} from "vitest";

import { D, DAY0, H, resetWorld, review, setup, world } from "./fakes/world";
import { load, texts } from "./load";

const NOW = new Date(2026, 11, 13, 10, 0).getTime();

let t: Awaited<ReturnType<typeof load>>;
let debug: MockInstance<typeof console.debug>;

beforeEach(async () => {
    // No minute or path timer outlives the test.
    vi.useFakeTimers({ toFake: ["Date", "setInterval"], now: NOW });
    // Its own window: an earlier test's watcher mustn't hear this one's links.
    vi.stubGlobal("window", new EventTarget());
    debug = vi.spyOn(console, "debug").mockImplementation(() => {});
    resetWorld();
    t = await load();
});
afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
});

const checks = () =>
    debug.mock.calls
        .map(([text]) => String(text))
        .filter((text) => text.startsWith("[bunpro-fsrs] check "));

/** Starts the watching as a page load does, and waits its first check out. */
async function watching() {
    t.watchSyncDue();
    await t.syncsSettled();
    debug.mockClear();
    world().notices.length = 0;
}

function linkNow() {
    const link = t.loadLink();
    if (!link) throw new Error("not linked");
    return link;
}

/** Not due on Bunpro, and at stage 5 with Anki's interval at 10 days: rule 6. */
const atWrongStage = () =>
    setup([{ gp: 1, due: DAY0 + 3, next: NOW + 30 * D }]);

describe("linking a deck", () => {
    it("checks it in full at once, though a full check just ran", async () => {
        const link = linkNow();
        atWrongStage();
        await watching();
        review(1).streak = 5;
        review(1).next = NOW + 30 * D;
        world().bunpro.length = 0;
        await t.clearLink();
        world().gm.set("syncLastFull", NOW);
        t.saveLink(link);
        expect(t.lastSyncRun()).toBe(0);
        await t.syncsSettled();
        expect(world().bunpro).toEqual(["set 10 7"]);
        expect(checks()).toEqual([
            expect.stringMatching(/^\[bunpro-fsrs\] check link full: /),
        ]);
        expect(t.lastSyncRun()).toBe(NOW);
        // An automatic run: what it changed is logged.
        expect(texts(world().notices)).toContain(
            "Reason: its Anki interval is 10 d.",
        );
    });

    it("says nothing when there is nothing to change", async () => {
        setup([]);
        await watching();
        t.saveLink(linkNow());
        await t.syncsSettled();
        expect(checks()).toHaveLength(1);
        expect(world().notices).toEqual([]);
    });

    it("still checks in full after a sync that was running", async () => {
        atWrongStage();
        await watching();
        world().onHydrate = () => t.saveLink(linkNow());
        await t.full();
        await t.syncsSettled();
        expect(checks()).toEqual([
            expect.stringMatching(/^\[bunpro-fsrs\] check manual full: /),
            expect.stringMatching(/^\[bunpro-fsrs\] check link full: /),
        ]);
    });

    it("starts nothing on unlinking", async () => {
        atWrongStage();
        await watching();
        await t.clearLink();
        await t.syncsSettled();
        expect(checks()).toEqual([]);
        expect(t.lastSyncRun()).toBe(0);
    });

    it("tells a problem of the old link again", async () => {
        setup([{ gp: 2, due: DAY0 + 3, next: NOW - H }]);
        world().reviews.delete(2);
        await watching();
        for (let i = 0; i < 2; i++) {
            t.saveLink(linkNow());
            await t.syncsSettled();
            expect(texts(world().notices)).toContain(
                "gp2: not synced. Reason: not found",
            );
            world().notices.length = 0;
        }
    });

    it("does nothing of this when the account is added to the link", async () => {
        atWrongStage();
        await watching();
        world().gm.set("syncLastRun", 5);
        world().gm.set("syncLastFull", 6);
        world().gm.set("syncWarned", ["a"]);
        t.saveLink({ ...linkNow(), bunproUsername: "other" }, { quiet: true });
        await t.syncsSettled();
        expect(checks()).toEqual([]);
        expect(t.lastSyncRun()).toBe(5);
        expect(world().gm.get("syncLastFull")).toBe(6);
        expect(world().gm.get("syncWarned")).toEqual(["a"]);
    });
});
