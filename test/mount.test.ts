// @vitest-environment happy-dom
// @vitest-environment-options {"url": "https://bunpro.jp/dashboard"}
/**
 * Living in Bunpro's page: the script's start-up, the Settings dialog, the
 * bridge buttons of item and deck pages, and shadow roots (the status indicator,
 * its actions and the notifications log: indicator.test.ts).
 */
import { readFileSync } from "node:fs";

import { cleanup, fireEvent, within } from "@testing-library/preact";
import {
    afterEach,
    beforeAll,
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from "vitest";

import { DAY0, resetWorld, setup, world } from "./fakes/world";
import { viWaitFor } from "./waitFor";

const NOW = new Date(2026, 11, 13, 10, 0).getTime();
const LINK = {
    deckId: 1,
    deckName: "Bunpro",
    noteTypeId: 2,
    noteTypeName: "Bunpro stub",
    linkedAt: "2026-12-11T00:00:00.000Z",
    bunproUserId: 1,
    bunproUsername: "user1",
};

// The one document keeps the listeners every start of the script added: a later
// test's event would reach the earlier tests' modules too, and their queued
// work would run against the later test's world.
const listening: [string, EventListenerOrEventListenerObject][] = [];

// Timers the script starts (the sync poll, the path watcher) would fire after
// the test's page is gone, so they're recorded and cleared after each test.
const started: { clear: () => void }[] = [];
const realSetTimeout = globalThis.setTimeout;
const realSetInterval = globalThis.setInterval;

// The first load of everything it imports, in a busy run, is slow.
beforeAll(async () => {
    await import("@/ui/Indicator");
}, 60_000);

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((
        ...args: Parameters<typeof setTimeout>
    ) => {
        const id = realSetTimeout(...args);
        started.push({ clear: () => clearTimeout(id) });
        return id;
    }) as typeof setTimeout);
    vi.spyOn(globalThis, "setInterval").mockImplementation(((
        ...args: Parameters<typeof setInterval>
    ) => {
        const id = realSetInterval(...args);
        started.push({ clear: () => clearInterval(id) });
        return id;
    }) as typeof setInterval);
    resetWorld();
    vi.resetModules();
    history.replaceState(null, "", "/dashboard");
    const add = document.addEventListener.bind(document);
    vi.spyOn(document, "addEventListener").mockImplementation(
        (type, listener, options) => {
            listening.push([type, listener]);
            add(type, listener, options);
        },
    );
});
afterEach(() => {
    for (const timer of started.splice(0)) timer.clear();
    for (const [type, listener] of listening.splice(0))
        document.removeEventListener(type, listener);
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    for (const host of document.querySelectorAll("[id^=bunpro-fsrs]"))
        host.remove();
    document.documentElement.style.removeProperty("--c-secondary-bg");
    document.body.removeAttribute("style");
});

/** What a shadow host shows, queried like the page. */
function inside(id: string) {
    const root = document.getElementById(id)?.shadowRoot;
    if (!root) throw new Error(`no #${id}`);
    return within(root as unknown as HTMLElement);
}

/** Takes <body> away until `restore` (the script can start before it exists). */
function withoutBody() {
    const body = document.body;
    body.remove();
    return () => document.documentElement.append(body);
}

describe("shadow roots", () => {
    it("hold the stylesheet and match Bunpro's light or dark theme", async () => {
        const { mountShadow } = await import("@/ui/page");
        const light = mountShadow("bunpro-fsrs-a", document.createElement("p"));
        expect(light.style.colorScheme).toBe("light");
        // Vitest doesn't load CSS: the stylesheet is there, empty.
        expect(light.shadowRoot?.querySelector("style")).not.toBeNull();
        document.documentElement.style.setProperty(
            "--c-secondary-bg",
            "24 24 27",
        );
        const dark = mountShadow("bunpro-fsrs-b", document.createElement("p"));
        expect(dark.style.colorScheme).toBe("dark");
    });

    it.each([
        ["its --bg_secondary", "--bg_secondary", "rgba(32, 32, 32, 1)", "dark"],
        ["a dark background", "background-color", "rgb(23, 23, 23)", "dark"],
        ["without commas", "background-color", "rgb(23 23 23)", "dark"],
        ["a light one", "background-color", "rgb(252, 252, 252)", "light"],
        ["no background", "background-color", "transparent", "light"],
        ["a clear one", "background-color", "rgba(0, 0, 0, 0)", "light"],
        ["an unreadable one", "--bg_secondary", "black", "light"],
        ["nothing", "--unrelated", "1", "light"],
    ])(
        "on an older page, follow <body>: %s",
        async (_, property, value, scheme) => {
            const { mountShadow } = await import("@/ui/page");
            document.body.style.setProperty(property, value);
            const host = mountShadow(
                "bunpro-fsrs-a",
                document.createElement("p"),
            );
            expect(host.style.colorScheme).toBe(scheme);
        },
    );

    it("prefer the newer pages' variable to the Rails one", async () => {
        const { mountShadow } = await import("@/ui/page");
        document.documentElement.style.setProperty(
            "--c-secondary-bg",
            "252 252 252",
        );
        document.body.style.setProperty(
            "--bg_secondary",
            "rgba(32, 32, 32, 1)",
        );
        const host = mountShadow("bunpro-fsrs-a", document.createElement("p"));
        expect(host.style.colorScheme).toBe("light");
    });

    it.each([
        ["fg", "primary-fg", "fg_primary"],
        ["fg2", "secondary-fg", "fg_secondary"],
        ["fg3", "tertiary-fg", "fg_tertiary"],
        ["bg", "secondary-bg", "bg_secondary"],
        ["bg2", "primary-bg", "bg_primary"],
        ["field", "tertiary-bg", "bg_tertiary"],
        ["rim", "rim", "bg_rim"],
        ["accent", "primary-accent", "accent_primary"],
        ["error", "error", "general_error"],
        ["warning", "warning", "general_warning"],
        ["correct", "correct", "quiz_correct"],
    ])(
        "take --%s from --c-%s, else --%s, else a default",
        (name, next, rails) => {
            // Read from disk: Vitest doesn't load CSS, and none is computed.
            const css = readFileSync("src/ui/styles.css", "utf8");
            expect(css).toContain(`--next-${name}: rgb(var(--c-${next}));`);
            expect(css).toMatch(
                new RegExp(
                    `--${name}: var\\(--next-${name}, var\\(--${rails}, rgb\\([\\d ]+\\)\\)\\);`,
                ),
            );
        },
    );

    it("watch the path with one timer for every listener", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setInterval"], now: NOW });
        const { onPathChange } = await import("@/ui/page");
        const heard: string[] = [];
        onPathChange(() => heard.push("a"));
        onPathChange(() => heard.push("b"));
        vi.advanceTimersByTime(500);
        expect(heard).toEqual([]);
        history.pushState(null, "", "/reviews");
        vi.advanceTimersByTime(500);
        expect(heard).toEqual(["a", "b"]);
        vi.advanceTimersByTime(1000);
        expect(heard).toHaveLength(2);
    });
});

describe("the Settings dialog", () => {
    // Closed, as an open one keeps its listeners on the window.
    afterEach(() =>
        document
            .getElementById("bunpro-fsrs-settings")
            ?.shadowRoot?.querySelector("dialog")
            ?.close(),
    );

    it("opens once, and again after closing", async () => {
        const { openSettings } = await import("@/ui/dialog");
        openSettings();
        openSettings();
        expect(document.querySelectorAll("#bunpro-fsrs-settings")).toHaveLength(
            1,
        );
        const dialog = document
            .getElementById("bunpro-fsrs-settings")
            ?.shadowRoot?.querySelector("dialog");
        expect(dialog?.open).toBe(true);
        expect(
            await inside("bunpro-fsrs-settings").findByText("Bunpro FSRS"),
        ).toBeTruthy();
        (
            await inside("bunpro-fsrs-settings").findByRole("button", {
                name: "Close",
            })
        ).click();
        expect(document.getElementById("bunpro-fsrs-settings")).toBeNull();
        openSettings();
        expect(document.getElementById("bunpro-fsrs-settings")).not.toBeNull();
    });

    it("keeps keys from Bunpro's shortcuts while open", async () => {
        const { openSettings } = await import("@/ui/dialog");
        const shortcut = vi.fn((event: Event) => event.preventDefault());
        const types = ["keydown", "keypress", "keyup"];
        for (const type of types) document.addEventListener(type, shortcut);
        const press = (target: Element) =>
            types.map((type) =>
                target.dispatchEvent(
                    new KeyboardEvent(type, {
                        key: "Escape",
                        bubbles: true,
                        cancelable: true,
                        composed: true,
                    }),
                ),
            );
        openSettings();
        const close = await inside("bunpro-fsrs-settings").findByRole(
            "button",
            { name: "Close" },
        );
        // Not cancelled, so the browser closes the dialog on Escape.
        expect(press(close)).toEqual([true, true, true]);
        expect(press(document.body)).toEqual([true, true, true]);
        expect(shortcut).not.toHaveBeenCalled();
        close.click();
        expect(press(document.body)).toEqual([false, false, false]);
        expect(shortcut).toHaveBeenCalledTimes(3);
        for (const type of types) document.removeEventListener(type, shortcut);
    });

    it("calls back once after closing, only the caller who opened it", async () => {
        const { openSettings } = await import("@/ui/dialog");
        const first = vi.fn(() =>
            document.getElementById("bunpro-fsrs-settings"),
        );
        const second = vi.fn();
        openSettings("general", first);
        openSettings("general", second);
        expect(first).not.toHaveBeenCalled();
        const close = () =>
            inside("bunpro-fsrs-settings").findByRole("button", {
                name: "Close",
            });
        (await close()).click();
        expect(first).toHaveBeenCalledTimes(1);
        // The dialog is gone by then.
        expect(first).toHaveReturnedWith(null);
        openSettings("general", second);
        (await close()).click();
        expect(first).toHaveBeenCalledTimes(1);
        expect(second).toHaveBeenCalledTimes(1);
    });

    /** Opens Settings as a box from 100 to 300 each way, and returns it. */
    const openBoxed = async () => {
        const { openSettings } = await import("@/ui/dialog");
        openSettings();
        const dialog = document
            .getElementById("bunpro-fsrs-settings")
            ?.shadowRoot?.querySelector("dialog");
        if (!dialog) throw new Error("no dialog");
        vi.spyOn(dialog, "getBoundingClientRect").mockReturnValue({
            left: 100,
            top: 100,
            right: 300,
            bottom: 300,
        } as DOMRect);
        return dialog;
    };
    const shown = () =>
        document.getElementById("bunpro-fsrs-settings") !== null;
    /** A press on one spot and the click a browser then sends to another. */
    const pressAndClick = (
        from: [Element, number, number],
        to: [Element, number, number],
    ) => {
        const [down, downX, downY] = from;
        fireEvent.pointerDown(down, { clientX: downX, clientY: downY });
        const [up, upX, upY] = to;
        fireEvent.click(up, { clientX: upX, clientY: upY });
    };

    it.each([
        ["left of", 50, 200],
        ["right of", 350, 200],
        ["above", 200, 50],
        ["below", 200, 350],
    ])("closes on a click %s it", async (_, x, y) => {
        const dialog = await openBoxed();
        pressAndClick([dialog, x, y], [dialog, x, y]);
        expect(shown()).toBe(false);
    });

    it("stays open on a press or a release inside it", async () => {
        const dialog = await openBoxed();
        const heading = await inside("bunpro-fsrs-settings").findByText(
            "Bunpro FSRS",
        );
        // Its padding: the dialog is the target, the point inside its box.
        pressAndClick([dialog, 110, 110], [dialog, 110, 110]);
        pressAndClick([heading, 200, 120], [heading, 200, 120]);
        // Text selected and released outside: the click goes to the dialog.
        pressAndClick([heading, 200, 120], [dialog, 50, 50]);
        pressAndClick([dialog, 110, 110], [dialog, 50, 50]);
        pressAndClick([dialog, 50, 50], [dialog, 110, 110]);
        // A click that the keyboard sends has no coordinates.
        pressAndClick([dialog, 50, 50], [heading, 0, 0]);
        expect(shown()).toBe(true);
    });
});

describe("bridge buttons on item and deck pages", () => {
    it("follow the path: item, same item, deck, elsewhere", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setInterval"], now: NOW });
        setup([{ gp: 1, next: null }]);
        world().items.push({
            type: "GrammarPoint",
            id: 1,
            title: "gp1",
            slug: "s1",
        });
        world().bunproDecks["N5"] = { title: "JLPT N5", units: [] };
        (await import("@/storage")).saveLink(LINK, { quiet: true });
        history.pushState(null, "", "/grammar_points/s1");
        const { mountIndicator } = await import("@/ui/indicatorMount");
        mountIndicator();
        const panel = () => inside("bunpro-fsrs-status");
        expect(
            await panel().findByRole("button", { name: "In Anki ✓" }),
        ).toBeTruthy();
        const host = document.getElementById("bunpro-fsrs-status");

        history.pushState(null, "", "/grammar_points/s1/discussion");
        vi.advanceTimersByTime(500);
        expect(document.getElementById("bunpro-fsrs-status")).toBe(host);

        history.pushState(null, "", "/decks/N5/jlpt-n5");
        vi.advanceTimersByTime(500);
        expect(
            await panel().findByRole("button", { name: "Bridge deck to Anki" }),
        ).toBeTruthy();
        expect(document.getElementById("bunpro-fsrs-status")).toBe(host);

        for (const path of ["/decks/my_decks", "/dashboard"]) {
            history.pushState(null, "", path);
            vi.advanceTimersByTime(500);
            await viWaitFor(() =>
                expect(
                    panel().queryByRole("button", { name: /Bridge|In Anki/ }),
                ).toBeNull(),
            );
        }
        expect(document.getElementById("bunpro-fsrs-status")).toBe(host);
    });

    it("wait for the page's body", async () => {
        history.pushState(null, "", "/vocabs/ginkou");
        const restore = withoutBody();
        const { mountIndicator } = await import("@/ui/indicatorMount");
        mountIndicator();
        expect(document.getElementById("bunpro-fsrs-status")).toBeNull();
        restore();
        document.dispatchEvent(new Event("DOMContentLoaded"));
        expect(
            await inside("bunpro-fsrs-status").findByRole("button", {
                name: "Settings",
            }),
        ).toBeTruthy();
    });
});

describe("start-up", () => {
    it("adds the menu commands and starts syncing after the page's own requests", async () => {
        vi.useFakeTimers({
            toFake: ["Date", "setTimeout", "setInterval"],
            now: NOW,
        });
        await import("@/main");
        expect([...world().menu.keys()]).toEqual([
            "Settings",
            "Sync with Anki now",
        ]);
        world().menu.get("Settings")?.();
        expect(document.getElementById("bunpro-fsrs-settings")).not.toBeNull();
        world().menu.get("Sync with Anki now")?.();
        await vi.advanceTimersByTimeAsync(0);
        expect(world().notices).toContainEqual({
            kind: "warn",
            text: "Not linked to Anki yet: open Settings to set up.",
        });
        world().notices.length = 0;
        await vi.advanceTimersByTimeAsync(1500);
        expect(world().notices).toEqual([]); // automatic: quiet when unlinked
    });

    it("mounts the status indicator, whose actions open Settings", async () => {
        vi.useFakeTimers({
            toFake: ["Date", "setTimeout", "setInterval"],
            now: NOW,
        });
        await import("@/main");
        const corner = document.getElementById("bunpro-fsrs-status");
        const indicator =
            corner?.shadowRoot?.querySelector<HTMLElement>(".indicator");
        expect(indicator?.getAttribute("aria-label")).toBe(
            "Not linked to Anki: open Settings",
        );
        indicator?.click();
        inside("bunpro-fsrs-status")
            .getByRole("button", { name: "Settings" })
            .click();
        await vi.advanceTimersByTimeAsync(0);
        expect(document.getElementById("bunpro-fsrs-settings")).not.toBeNull();
        expect(world().notices).toEqual([]);
    });

    /**
     * The review page lists item 70 (stub 7000) with one miss in wrap-up,
     * after the script started and, if `wrapups` is false, after that switch
     * was turned off (in another tab, say).
     */
    const pageListsMiss = async (wrapups: boolean) => {
        // Still loading: syncing never starts. On a slow machine it would, and
        // could run on into the next test and move that one's items.
        Object.defineProperty(document, "readyState", {
            value: "loading",
            configurable: true,
        });
        setup([{ gp: 70, studied: 10, acc: 90, counts: "10/1", next: null }]);
        world().reviewLog.push({ cardId: 7000, id: 1, ease: 3 });
        const storage = await import("@/storage");
        storage.saveLink(LINK, { quiet: true });
        await import("@/main");
        storage.saveExperiments({ ...storage.loadExperiments(), wrapups });
        const record = {
            id: "700",
            attributes: {
                reviewable_type: "GrammarPoint",
                reviewable_id: 70,
                streak: 5,
                next_review: null,
                times_studied: 10,
                accuracy: 90,
                review_misses: 1,
            },
        };
        Reflect.deleteProperty(document, "readyState");
        document.dispatchEvent(
            new CustomEvent("bunpro-fsrs:pending-reviews", {
                detail: JSON.stringify([record]),
            }),
        );
    };

    it("queues the misses the review page lists", async () => {
        await pageListsMiss(true);
        await viWaitFor(() => expect(world().anki).toContain("answer 7000 1"));
        // The task may still be finishing: let it end before the world is reset.
        const { afterAnswers } = await import("@/bridge/forward");
        await afterAnswers(async () => {});
    });

    it("queues nothing from the page's list with the wrap-up switch off", async () => {
        await pageListsMiss(false);
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(world().anki.filter((a) => a.startsWith("answer"))).toEqual([]);
    });

    it("checks the items a change on Bunpro's page names", async () => {
        // Still loading: syncing never starts, so no timer outlives the test.
        Object.defineProperty(document, "readyState", {
            value: "loading",
            configurable: true,
        });
        setup([
            { gp: 71, due: DAY0 + 3, next: NOW - 3600e3 },
            { gp: 72, due: DAY0 + 3, next: NOW - 3600e3 },
        ]);
        const storage = await import("@/storage");
        storage.saveLink(LINK, { quiet: true });
        await import("@/main");
        document.dispatchEvent(
            new CustomEvent("bunpro-fsrs:review-action", {
                detail: JSON.stringify({
                    body: JSON.stringify({
                        action_type: "set_streak",
                        review_ids: [710],
                    }),
                }),
            }),
        );
        // The check has started by now: wait for it, however slow the machine.
        const { syncsSettled } = await import("@/bridge/syncDue");
        await syncsSettled();
        Reflect.deleteProperty(document, "readyState");
        expect(world().bunpro).toHaveLength(1);
        expect(world().bunpro[0]).toMatch(/^set 710 /);
        const { afterAnswers } = await import("@/bridge/forward");
        await afterAnswers(async () => {});
    });

    /** The page announces a review session's start; resolves with what had happened when the script let it go. */
    const sessionStarts = async () => {
        Object.defineProperty(document, "readyState", {
            value: "loading",
            configurable: true,
        });
        // Not due in Anki, but due on Bunpro: the kept queue (read just now) doesn't show it.
        setup([{ gp: 73, due: DAY0 + 3, next: NOW - 3600e3 }]);
        world().gm.set("queueLastRead", NOW);
        // A quick check, not the hourly full one that would see it anyway.
        world().gm.set("syncLastFull", NOW);
        const storage = await import("@/storage");
        storage.saveLink(LINK, { quiet: true });
        await import("@/main");
        const acked = new Promise<{ detail: string; writes: string[] }>(
            (resolve) =>
                document.addEventListener("bunpro-fsrs:session-ack", (e) =>
                    resolve({
                        detail: String((e as CustomEvent).detail),
                        writes: [...world().bunpro],
                    }),
                ),
        );
        document.dispatchEvent(
            new CustomEvent("bunpro-fsrs:session-start", {
                detail: JSON.stringify({ token: "t1" }),
            }),
        );
        return acked;
    };

    it("moves what Bunpro has due and Anki doesn't before it lets a review session start", async () => {
        const acked = await sessionStarts();
        expect(acked.detail).toBe("t1");
        expect(acked.writes).toEqual([expect.stringMatching(/^set 730 /)]);
        Reflect.deleteProperty(document, "readyState");
        const { afterAnswers } = await import("@/bridge/forward");
        await afterAnswers(async () => {});
    });

    it("lets a review session start at once when Anki can't be reached", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        world().before.findCards = () => {
            throw new Error("busy");
        };
        const acked = await sessionStarts();
        expect(acked.writes).toEqual([]);
        Reflect.deleteProperty(document, "readyState");
    });

    /**
     * The page announces a read of its due counts, then the tab becomes
     * visible, in one task (a microtask checkpoint between). Resolves with the Bunpro writes made when the
     * script let the read go.
     */
    const dueReads = async (sync: boolean) => {
        Object.defineProperty(document, "readyState", {
            value: "loading",
            configurable: true,
        });
        setup([{ gp: 74, due: DAY0 + 3, next: NOW - 3600e3 }]);
        world().gm.set("syncLastFull", NOW);
        // No poll timer outlives the test.
        vi.useFakeTimers({ toFake: ["Date", "setInterval"], now: NOW });
        await import("@/main");
        // Started while not linked: its first run ends at once, and the
        // listener for the tab becoming visible is in place.
        const { watchSyncDue } = await import("@/bridge/syncDue");
        watchSyncDue();
        const storage = await import("@/storage");
        storage.saveLink(LINK, { quiet: true });
        const acked = new Promise<{ detail: string; writes: string[] }>(
            (resolve) =>
                document.addEventListener("bunpro-fsrs:due-ack", (e) =>
                    resolve({
                        detail: String((e as CustomEvent).detail),
                        writes: [...world().bunpro],
                    }),
                ),
        );
        document.dispatchEvent(
            new CustomEvent("bunpro-fsrs:due-start", {
                detail: JSON.stringify({ token: "t2" }),
            }),
        );
        if (sync) {
            // A browser runs the microtasks between two listeners of one
            // event: only the next task is sure to come after them all.
            await Promise.resolve();
            Object.defineProperty(document, "visibilityState", {
                value: "visible",
                configurable: true,
            });
            document.dispatchEvent(new Event("visibilitychange"));
        }
        return acked;
    };

    it("holds the page's read of its due counts until the sync running then has moved the items", async () => {
        const acked = await dueReads(true);
        expect(acked.detail).toBe("t2");
        expect(acked.writes).toEqual([expect.stringMatching(/^set 740 /)]);
        Reflect.deleteProperty(document, "readyState");
        Reflect.deleteProperty(document, "visibilityState");
        const { afterAnswers } = await import("@/bridge/forward");
        await afterAnswers(async () => {});
    });

    it("lets a read of the due counts go at once when no sync runs", async () => {
        const acked = await dueReads(false);
        expect(acked.detail).toBe("t2");
        expect(acked.writes).toEqual([]);
        Reflect.deleteProperty(document, "readyState");
    });

    /** The page's own read of items 71 and 72 (one without a stub) reaches the script. */
    const pageReads = async (reviewIds: number[], nudged = false) => {
        Object.defineProperty(document, "readyState", {
            value: "loading",
            configurable: true,
        });
        setup([
            { gp: 71, due: DAY0 + 3, next: NOW - 3600e3 },
            { gp: 72, due: DAY0 + 3, next: NOW - 3600e3 },
        ]);
        world().stubs.delete(7200);
        const storage = await import("@/storage");
        storage.saveLink(LINK, { quiet: true });
        await import("@/main");
        world().gm.set("queueLastRead", NOW);
        document.dispatchEvent(
            new CustomEvent("bunpro-fsrs:reviews-read", {
                detail: JSON.stringify({
                    reviewIds,
                    reviewables: [],
                    nudged,
                }),
            }),
        );
        // The event started the check at once, if at all: wait for it.
        const { syncsSettled } = await import("@/bridge/syncDue");
        await syncsSettled();
        Reflect.deleteProperty(document, "readyState");
        const { afterAnswers } = await import("@/bridge/forward");
        await afterAnswers(async () => {});
    };

    it("checks the bridged items the page read", async () => {
        await pageReads([710, 720]);
        expect(world().bunpro).toHaveLength(1);
        expect(world().bunpro[0]).toMatch(/^set 710 /);
    });

    it("doesn't check items the page read because of the script's own nudge", async () => {
        await pageReads([710, 720], true);
        expect(world().bunpro).toEqual([]);
    });

    it("asks Bunpro nothing for items the page read that aren't bridged, and doesn't mark the queue changed", async () => {
        await pageReads([720]);
        expect(world().bunpro).toEqual([]);
        expect(world().gm.get("queueLastRead")).toBe(NOW);
    });

    it("waits for the page when it starts early", async () => {
        vi.useFakeTimers({
            toFake: ["Date", "setTimeout", "setInterval"],
            now: NOW,
        });
        Object.defineProperty(document, "readyState", {
            value: "loading",
            configurable: true,
        });
        const sync = await import("@/bridge/syncDue");
        const watch = vi.spyOn(sync, "watchSyncDue");
        await import("@/main");
        await vi.advanceTimersByTimeAsync(2000);
        expect(watch).not.toHaveBeenCalled();
        Reflect.deleteProperty(document, "readyState");
        document.dispatchEvent(new Event("DOMContentLoaded"));
        await vi.advanceTimersByTimeAsync(1500);
        expect(watch).toHaveBeenCalledTimes(1);
    });

    it("says to reinstall the dev loader when GM is missing", async () => {
        const error = vi.spyOn(console, "error").mockImplementation(() => {});
        (await import("./fakes/gm")).removeGM();
        await import("@/main");
        expect(error).toHaveBeenCalledWith(
            expect.stringContaining("GM functions missing"),
        );
        expect(world().menu.size).toBe(0);
    });
});
