// @vitest-environment happy-dom
// @vitest-environment-options {"url": "https://bunpro.jp/dashboard"}
/**
 * The status indicator on every Bunpro page (what it shows, dragging it, the
 * actions its click slides out) and the notifications log behind it, shown in
 * Settings.
 */
import { cleanup, fireEvent, within } from "@testing-library/preact";
import { h, render } from "preact";
import {
    afterEach,
    beforeAll,
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from "vitest";

import { setFromOtherTab } from "./fakes/gm";
import { D, resetWorld, review, setup, world } from "./fakes/world";
import { viWaitFor } from "./waitFor";

// The real notify (the other tests mock it and read what was told).
vi.unmock("@/ui/notice");

const NOW = new Date(2026, 11, 13, 14, 2).getTime();
const LINK = {
    deckId: 1,
    deckName: "Bunpro",
    noteTypeId: 2,
    noteTypeName: "Bunpro stub",
    linkedAt: "2026-12-11T00:00:00.000Z",
    bunproUserId: 1,
    bunproUsername: "user1",
};

// The one document keeps what each start of the script attached to it.
const listening: [EventTarget, string, EventListenerOrEventListenerObject][] =
    [];
const observers: MutationObserver[] = [];

// The first load of everything it imports, in a busy run, is slow.
beforeAll(async () => {
    await import("@/ui/Indicator");
}, 60_000);

beforeEach(() => {
    vi.useFakeTimers({
        toFake: ["Date", "setTimeout", "setInterval"],
        now: NOW,
    });
    resetWorld();
    vi.resetModules();
    history.replaceState(null, "", "/dashboard");
    for (const target of [document, window]) {
        const add = target.addEventListener.bind(target);
        vi.spyOn(target, "addEventListener").mockImplementation(
            (
                type: string,
                listener: EventListenerOrEventListenerObject,
                options?: boolean | AddEventListenerOptions,
            ) => {
                listening.push([target, type, listener]);
                add(type, listener, options);
            },
        );
    }
    vi.spyOn(globalThis, "requestAnimationFrame");
    const Real = MutationObserver;
    vi.stubGlobal(
        "MutationObserver",
        class extends Real {
            constructor(callback: MutationCallback) {
                super(callback);
                observers.push(this);
            }
        },
    );
});
afterEach(() => {
    // Unmounted like a page leaving, so the indicator lets go of what it listens to.
    const slot = host()?.shadowRoot?.lastElementChild;
    if (slot) render(null, slot);
    const dialog = settings()?.querySelector("dialog");
    if (dialog) render(null, dialog);
    for (const [target, type, listener] of listening.splice(0))
        target.removeEventListener(type, listener);
    for (const observer of observers.splice(0)) observer.disconnect();
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    for (const host of document.querySelectorAll("[id^=bunpro-fsrs]"))
        host.remove();
    document.body.replaceChildren();
});

const host = () => document.getElementById("bunpro-fsrs-status");
const root = () => {
    const shadow = host()?.shadowRoot;
    if (!shadow) throw new Error("no indicator host");
    return shadow;
};
const button = () => {
    const found = root().querySelector<HTMLElement>(".indicator");
    if (!found) throw new Error("no indicator");
    return found;
};
/** What the indicator says, which the state decides. */
const label = () => button().getAttribute("aria-label");
const state = () => button().className;
const settings = () =>
    document.getElementById("bunpro-fsrs-settings")?.shadowRoot;
const inSettings = () => {
    const shadow = settings();
    if (!shadow) throw new Error("Settings isn't open");
    const dialog = shadow.querySelector("dialog");
    if (!dialog) throw new Error("no dialog");
    return within(dialog);
};
const selectedTab = () =>
    settings()?.querySelector('[aria-selected="true"]')?.textContent;
const openTab = async (name: RegExp) => {
    fireEvent.click(inSettings().getByRole("tab", { name }));
    await settle();
};
/** The Log, oldest first. */
const entries = async () =>
    (
        await (await import("@/storage")).loadNotifications("", Infinity)
    ).entries.reverse();
const logged = async () => (await entries()).map((e) => `${e.kind}: ${e.text}`);
const settle = async () => {
    await vi.advanceTimersByTimeAsync(0);
    // The Log's IndexedDB takes a task per step.
    for (let i = 0; i < 30; i++)
        await new Promise((done) => setImmediate(done));
    await vi.advanceTimersByTimeAsync(0);
};
const actions = () => {
    const found = root().querySelector<HTMLElement>(".actions");
    if (!found) throw new Error("no actions");
    return found;
};
const isOut = () => actions().classList.contains("open");
const action = (name: string | RegExp) =>
    within(actions()).getByRole<HTMLButtonElement>("button", { name });
/** The row's own buttons, not a panel's. */
const actionNames = () =>
    [...actions().querySelectorAll(":scope > button")].map((b) =>
        b.getAttribute("aria-label"),
    );
const click = async (element: HTMLElement) => {
    element.click();
    await settle();
};
/** Slides the actions out and picks Settings. */
const viaIndicator = async () => {
    await click(button());
    await click(action(/^Settings/));
};

async function start(linked = true) {
    const storage = await import("@/storage");
    if (linked) storage.saveLink(LINK, { quiet: true });
    const { mountIndicator } = await import("@/ui/indicatorMount");
    mountIndicator();
    await settle();
    return { storage };
}

/** Shows `rect` for the hint button, placed on the page like Bunpro's. */
function addHint(
    rect: Partial<DOMRect> = { left: 20, top: 700, width: 40, height: 40 },
) {
    const article = document.createElement("article");
    const footer = document.createElement("footer");
    const first = document.createElement("div");
    const hint = document.createElement("button");
    first.append(hint);
    footer.append(first);
    article.append(footer);
    document.body.append(article);
    vi.spyOn(hint, "getBoundingClientRect").mockImplementation(
        () => ({ left: 0, top: 0, width: 0, height: 0, ...rect }) as DOMRect,
    );
    return { hint, article };
}

describe("the indicator's states", () => {
    it("is synced once linked, with the time of the last sync", async () => {
        await start();
        expect(state()).toBe("indicator synced");
        expect(label()).toBe("Linked to Anki");
        const { markSynced } = await import("@/status");
        markSynced();
        await settle();
        const time = new Date(NOW).toLocaleTimeString(undefined, {
            timeStyle: "short",
        });
        expect(label()).toBe(`Synced with Anki at ${time}`);
        expect(button().getAttribute("title")).toBe(label());
    });

    it("is disconnected, with its own words, when not linked", async () => {
        const { storage } = await start(false);
        expect(state()).toBe("indicator disconnected");
        expect(label()).toBe("Not linked to Anki: open Settings");
        storage.saveLink(LINK);
        await settle();
        expect(state()).toBe("indicator synced");
        await storage.clearLink();
        await settle();
        expect(state()).toBe("indicator disconnected");
    });

    it("shows syncing for at least half a second, then the state after", async () => {
        await start();
        const { tracked } = await import("@/status");
        let finish = () => {};
        const sync = tracked(
            () => new Promise<void>((resolve) => (finish = resolve)),
        );
        await settle();
        expect(state()).toBe("indicator syncing");
        expect(label()).toBe("Syncing with Anki");
        await vi.advanceTimersByTimeAsync(2000);
        expect(state()).toBe("indicator syncing");
        finish();
        await sync;
        await settle();
        expect(state()).toBe("indicator synced");

        // A short one is held until half a second has passed.
        await tracked(async () => {});
        await settle();
        expect(state()).toBe("indicator syncing");
        await vi.advanceTimersByTimeAsync(499);
        expect(state()).toBe("indicator syncing");
        await vi.advanceTimersByTimeAsync(1);
        expect(state()).toBe("indicator synced");
    });

    it("is disconnected while AnkiConnect can't be reached, until a request gets through", async () => {
        await start();
        const { anki } = await import("@/anki/connect");
        world().ankiDown = true;
        const failed = anki("deckNamesAndIds").catch(() => "failed");
        await vi.advanceTimersByTimeAsync(10);
        expect(await failed).toBe("failed");
        expect(state()).toBe("indicator disconnected");
        expect(label()).toBe("Can't reach AnkiConnect. Is Anki running?");

        world().ankiDown = false;
        const answered = anki("deckNamesAndIds");
        await vi.advanceTimersByTimeAsync(10);
        await answered;
        expect(state()).toBe("indicator synced");
    });

    it("counts unread warnings and errors, until the Log tab is opened", async () => {
        vi.spyOn(console, "info").mockImplementation(() => {});
        await start();
        const { notify } = await import("@/ui/notice");
        notify("ok", "Moved 1 item");
        await settle();
        expect(state()).toBe("indicator synced");

        notify("warn", "Not synced: gp1");
        await settle();
        expect(state()).toBe("indicator warning");
        expect(label()).toBe("1 unread warning: open Settings");

        notify("warn", "Not synced: gp2");
        notify("error", "Couldn't sync: Anki");
        await settle();
        expect(state()).toBe("indicator error");
        expect(label()).toBe(
            "1 unread error, 2 unread warnings: open Settings",
        );

        await click(button());
        expect(action("Settings").querySelector(".count")?.textContent).toBe(
            "3",
        );
        await click(action(/^Settings/));
        expect(isOut()).toBe(false);
        expect(selectedTab()).toBe("Log");
        expect(state()).toBe("indicator synced");
    });

    it("shows a sync before a disconnection before an error", async () => {
        vi.spyOn(console, "info").mockImplementation(() => {});
        await start();
        const { notify } = await import("@/ui/notice");
        const { tracked, setAnkiReachable } = await import("@/status");
        notify("error", "Couldn't sync: Anki");
        await settle();
        expect(state()).toBe("indicator error");
        setAnkiReachable(false);
        await settle();
        expect(state()).toBe("indicator disconnected");
        let finish = () => {};
        const run = tracked(
            () => new Promise<void>((resolve) => (finish = resolve)),
        );
        await settle();
        expect(state()).toBe("indicator syncing");
        finish();
        await run;
    });

    it("is mounted once, and again if Bunpro's page took it away", async () => {
        await start();
        expect(document.querySelectorAll("#bunpro-fsrs-status")).toHaveLength(
            1,
        );
        host()?.remove();
        document.body.append(document.createElement("p"));
        await settle();
        await vi.advanceTimersByTimeAsync(100);
        await settle();
        expect(document.querySelectorAll("#bunpro-fsrs-status")).toHaveLength(
            1,
        );
        expect(label()).toBe("Linked to Anki");

        history.pushState(null, "", "/reviews");
        await vi.advanceTimersByTimeAsync(500);
        expect(document.querySelectorAll("#bunpro-fsrs-status")).toHaveLength(
            1,
        );
    });

    it("waits for the page's body", async () => {
        const body = document.body;
        body.remove();
        (await import("@/storage")).saveLink(LINK, { quiet: true });
        const { mountIndicator } = await import("@/ui/indicatorMount");
        mountIndicator();
        expect(host()).toBeNull();
        document.documentElement.append(body);
        document.dispatchEvent(new Event("DOMContentLoaded"));
        await settle();
        expect(state()).toBe("indicator synced");
    });
});

describe("the notifications log", () => {
    const load = async () => {
        const info = vi.spyOn(console, "info").mockImplementation(() => {});
        const { notify } = await import("@/ui/notice");
        return { notify, info };
    };

    it("keeps each message with its time and kind, and shows nothing on the page", async () => {
        const { notify, info } = await load();
        notify("ok", "Moved 1 item");
        notify("warn", "Anki is closed");
        notify("error", "Couldn't sync");
        for (const text of ["Moved 1 item", "Anki is closed", "Couldn't sync"])
            expect(info).toHaveBeenCalledWith(`[bunpro-fsrs] ${text}`);
        expect(await entries()).toEqual([
            { id: 1, at: NOW, kind: "ok", text: "Moved 1 item" },
            { id: 2, at: NOW, kind: "warn", text: "Anki is closed" },
            { id: 3, at: NOW, kind: "error", text: "Couldn't sync" },
        ]);
        expect(document.body.children).toHaveLength(0);
    });

    it("logs before the page has a body", async () => {
        const { notify } = await load();
        const body = document.body;
        body.remove();
        notify("warn", "Early");
        document.documentElement.append(body);
        expect(await logged()).toEqual(["warn: Early"]);
    });

    it("gives the newest asked for, and says whether there are more", async () => {
        const { notify } = await load();
        for (let i = 1; i <= 101; i++) notify("ok", `n${i}`);
        const storage = await import("@/storage");
        const { entries: newest, more } = await storage.loadNotifications(
            "",
            100,
        );
        expect(newest).toHaveLength(100);
        expect([newest[0]?.text, newest.at(-1)?.text]).toEqual(["n101", "n2"]);
        expect(more).toBe(true);
        expect((await storage.loadNotifications("", 101)).more).toBe(false);
    });

    it("skips a stored entry that doesn't fit", async () => {
        world().gm.set("notifications", [{ id: 1, at: NOW, kind: "loud" }]);
        const { notify } = await load();
        expect(await logged()).toEqual([]);
        notify("warn", "Fresh");
        expect(await logged()).toEqual(["warn: Fresh"]);
    });

    it("counts one logged after a Clear as unread", async () => {
        const { notify } = await load();
        const storage = await import("@/storage");
        notify("warn", "One");
        storage.markNotificationsRead((await entries()).at(-1)?.id ?? 0);
        await storage.clearNotifications();
        notify("error", "Two");
        expect(await storage.unreadCounts()).toEqual({
            errors: 1,
            warnings: 0,
        });
    });

    it("is followed when another tab logs or marks it read", async () => {
        await start();
        await viaIndicator();
        vi.resetModules();
        const other = await import("@/storage");
        other.addNotification("warn", "From afar");
        await settle();
        expect(state()).toBe("indicator warning");
        const tab = inSettings().getByRole("tab", { name: /^Log/ });
        expect(tab.textContent).toBe("Log1");

        setFromOtherTab("notificationsReadTo", 1);
        await settle();
        expect(state()).toBe("indicator synced");
        expect(tab.textContent).toBe("Log");

        await openTab(/^Log/);
        expect(inSettings().getByText("From afar")).toBeTruthy();
        other.addNotification("error", "And another");
        await settle();
        expect(inSettings().getByText("And another")).toBeTruthy();
        // Seen, as the tab is open on a visible page.
        expect(state()).toBe("indicator synced");
    });

    it("ends up showing the newest of many logged at once", async () => {
        const { notify } = await load();
        await start();
        await viaIndicator();
        await openTab(/^Log/);
        // More than are shown, but each is a write: slow on a busy machine.
        for (let i = 1; i <= 250; i++) notify("warn", `n${i}`);
        await viWaitFor(() =>
            expect(inSettings().getByText("n250")).toBeTruthy(),
        );
        await viWaitFor(() => expect(state()).toBe("indicator synced"));
        const shown = [...(settings()?.querySelectorAll(".text") ?? [])].map(
            (text) => text.textContent,
        );
        expect([shown[0], shown.at(-1), shown.length]).toEqual([
            "n250",
            "n151",
            100,
        ]);
    });

    it("says it can't be read without IndexedDB, and counts nothing", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        Object.defineProperty(globalThis, "indexedDB", { value: undefined });
        const { notify } = await load();
        await start();
        expect(() => notify("error", "Lost")).not.toThrow();
        notify("warn", "Lost too");
        await settle();
        expect(state()).toBe("indicator synced");
        await viaIndicator();
        expect(selectedTab()).toBe("General");
        await openTab(/^Log/);
        expect(
            inSettings().getByText(
                "Can't read the Log in this browser's storage.",
            ),
        ).toBeTruthy();
        expect(warn).toHaveBeenCalledOnce();
    });

    it("says nothing until it is read, and nothing after it is closed", async () => {
        const { notify } = await load();
        notify("warn", "Unseen");
        await settle();
        const { Notifications } = await import("@/ui/Notifications");
        const slot = document.createElement("div");
        render(h(Notifications, {}), slot);
        expect(slot.textContent).toBe("");
        render(null, slot);
        await settle();
        expect(slot.textContent).toBe("");
        expect(world().gm.get("notificationsReadTo")).toBeUndefined();
    });

    it("is read one at a time, and once more after changes meanwhile", async () => {
        const { followLog } = await import("@/ui/kit");
        const replies: ((found: string) => void)[] = [];
        const shown: (string | null)[] = [];
        const listeners = world().gmListeners.size;
        const { refresh, stop } = followLog(
            () => new Promise<string>((resolve) => replies.push(resolve)),
            (found) => shown.push(found),
        );
        refresh();
        refresh();
        expect(replies).toHaveLength(1);
        replies[0]?.("old");
        await settle();
        expect(replies).toHaveLength(2);
        replies[1]?.("new");
        await settle();
        expect(replies).toHaveLength(2);
        expect(shown).toEqual(["old", "new"]);

        refresh();
        refresh();
        stop();
        expect(world().gmListeners.size).toBe(listeners);
        replies[2]?.("late");
        await settle();
        expect(replies).toHaveLength(3);
        expect(shown).toEqual(["old", "new"]);
    });

    it("isn't read by a tab left open in a background page", async () => {
        const hidden = vi
            .spyOn(document, "visibilityState", "get")
            .mockReturnValue("hidden");
        const { notify } = await load();
        await start();
        await viaIndicator();
        await openTab(/^Log/);
        notify("warn", "Unseen");
        await settle();
        expect(state()).toBe("indicator warning");
        hidden.mockReturnValue("visible");
        document.dispatchEvent(new Event("visibilitychange"));
        await settle();
        expect(state()).toBe("indicator synced");
    });
});

describe("the Log tab", () => {
    const load = async () => {
        vi.spyOn(console, "info").mockImplementation(() => {});
        const { notify } = await import("@/ui/notice");
        return notify;
    };

    it("lists the newest first, each with its date and time", async () => {
        const notify = await load();
        vi.setSystemTime(NOW - D);
        notify("error", "Yesterday's");
        vi.setSystemTime(NOW);
        notify("warn", "Today's");
        notify("ok", "Latest");
        await start();
        await viaIndicator();
        const rows = [...(settings()?.querySelectorAll("li") ?? [])];
        const time = (at: number) =>
            new Date(at).toLocaleString(undefined, {
                day: "2-digit",
                month: "2-digit",
                year: "2-digit",
                hour: "2-digit",
                minute: "2-digit",
            });
        expect(
            rows.map((row) => [
                row.querySelector("time")?.textContent,
                row.querySelector(".kind")?.getAttribute("aria-label"),
                row.querySelector(".kind")?.className,
                row.querySelector(".text")?.textContent,
            ]),
        ).toEqual([
            [time(NOW), "OK", "kind ok", "Latest"],
            [time(NOW), "Warning", "kind warn", "Today's"],
            [time(NOW - D), "Error", "kind error", "Yesterday's"],
        ]);
    });

    it("is emptied by Clear", async () => {
        const notify = await load();
        notify("warn", "Gone soon");
        await start();
        await viaIndicator();
        fireEvent.click(
            inSettings().getByRole("button", { name: "Clear the Log" }),
        );
        await settle();
        fireEvent.click(inSettings().getByRole("button", { name: "Delete" }));
        await settle();
        expect(await logged()).toEqual([]);
        expect(inSettings().getByText("Nothing logged yet.")).toBeTruthy();
        expect(
            inSettings().queryByRole("button", { name: "Clear the Log" }),
        ).toBeNull();
    });
});

describe("clicking the indicator", () => {
    it("then Settings, opens it on General, and syncs nothing", async () => {
        vi.spyOn(console, "info").mockImplementation(() => {});
        await start();
        const { notify } = await import("@/ui/notice");
        notify("ok", "Fine");
        await settle();
        await click(button());
        expect(settings()).toBeUndefined();
        expect(action("Settings").getAttribute("title")).toBe("Settings");
        expect(action("Settings").textContent).toBe("");
        expect(action("Settings").querySelector(".lucide-settings")).not.toBe(
            null,
        );
        await click(action("Settings"));
        expect(selectedTab()).toBe("General");
        const { syncRunning } = await import("@/bridge/syncDue");
        expect(syncRunning()).toBe(false);
        expect(world().anki).toEqual([]);
        expect(world().bunpro).toEqual([]);
    });
});

/** The window, without scrollbars. */
let size = { width: 800, height: 600 };
/** Starts the indicator in a window of 800 × 600, where it is drawn at `at`. */
async function startDraggable(at = { left: 24, top: 534 }) {
    size = { width: 800, height: 600 };
    vi.spyOn(document.documentElement, "clientWidth", "get").mockImplementation(
        () => size.width,
    );
    vi.spyOn(
        document.documentElement,
        "clientHeight",
        "get",
    ).mockImplementation(() => size.height);
    const started = await start();
    const capture = vi.fn();
    button().setPointerCapture = capture;
    vi.spyOn(button(), "getBoundingClientRect").mockReturnValue(at as DOMRect);
    return { ...started, capture };
}
const pointer = async (
    type: "pointerDown" | "pointerMove" | "pointerUp" | "pointerCancel",
    x: number,
    y: number,
    button_ = 0,
) => {
    fireEvent[type](button(), {
        clientX: x,
        clientY: y,
        button: button_,
        pointerId: 1,
    });
    await settle();
};
/** A press 10px inside the indicator, released at the pointer's new spot. */
const drag = async (x: number, y: number) => {
    await pointer("pointerDown", 34, 544);
    await pointer("pointerMove", x, y);
    await pointer("pointerUp", x, y);
    // What a browser sends after it.
    button().click();
    await settle();
};
const placed = () => {
    const { left, right, top, bottom } = button().style;
    return { left, right, top, bottom };
};
const saved = () => world().gm.get("indicatorPosition");

describe("closing Settings", () => {
    const close = async () => {
        await click(inSettings().getByRole("button", { name: "Close" }));
        expect(settings()).toBeUndefined();
    };

    it("puts the focus back on the indicator it was opened from", async () => {
        await start();
        await viaIndicator();
        expect(root().activeElement).not.toBe(button());
        await close();
        expect(root().activeElement).toBe(button());
    });

    it("leaves the focus alone when it was opened otherwise", async () => {
        await start();
        const { openSettings } = await import("@/ui/dialog");
        openSettings();
        await settle();
        await close();
        expect(root().activeElement).toBeNull();
    });
});

describe("dragging the indicator", () => {
    it("takes a press that moves under 5px as a click", async () => {
        await startDraggable();
        await pointer("pointerMove", 100, 100); // not pressed
        await drag(36, 544);
        expect(isOut()).toBe(true);
        expect(saved()).toBeUndefined();
        expect(placed()).toEqual({ left: "", right: "", top: "", bottom: "" });
    });

    it("follows the pointer, inside the window", async () => {
        const { capture } = await startDraggable();
        await pointer("pointerDown", 34, 544);
        await pointer("pointerMove", 210, 310);
        expect(placed()).toEqual({
            left: "200px",
            right: "auto",
            top: "300px",
            bottom: "auto",
        });
        await pointer("pointerMove", 2000, -50);
        expect(placed()).toMatchObject({ left: "758px", top: "0px" });
        expect(capture).toHaveBeenCalledWith(1);
        await pointer("pointerCancel", 2000, -50);
        expect(saved()).toBeUndefined();
        expect(placed()).toMatchObject({ left: "", top: "" });
    });

    it.each([
        [110, 110, "top-left", 100, 100, { left: "100px", top: "100px" }],
        [710, 110, "top-right", 58, 100, { right: "58px", top: "100px" }],
        [110, 510, "bottom-left", 100, 58, { left: "100px", bottom: "58px" }],
        [710, 510, "bottom-right", 58, 58, { right: "58px", bottom: "58px" }],
    ])(
        "saves the nearest corner when dropped at %i, %i, without showing the actions",
        async (toX, toY, corner, x, y, style) => {
            await startDraggable();
            await drag(toX, toY);
            expect(isOut()).toBe(false);
            expect(saved()).toEqual({ corner, x, y });
            expect(placed()).toEqual({
                left: "auto",
                right: "auto",
                top: "auto",
                bottom: "auto",
                ...style,
            });
        },
    );

    it("shows the actions on a key or a new press after a drag", async () => {
        await startDraggable();
        await pointer("pointerDown", 34, 544);
        await pointer("pointerMove", 200, 200);
        await pointer("pointerUp", 200, 200);
        // Enter on a button: a keydown, then a click.
        fireEvent.keyDown(button(), { key: "Enter" });
        await click(button());
        expect(isOut()).toBe(true);
    });

    it("leaves the right button alone", async () => {
        await startDraggable();
        await pointer("pointerDown", 34, 544, 2);
        await pointer("pointerMove", 200, 200, 2);
        await pointer("pointerUp", 200, 200, 2);
        expect(saved()).toBeUndefined();
    });

    it("is drawn inside a smaller window, and back at its spot in a larger one", async () => {
        const position = { corner: "top-left", x: 700, y: 500 };
        world().gm.set("indicatorPosition", position);
        await startDraggable();
        expect(placed()).toMatchObject({ left: "700px", top: "500px" });
        size = { width: 400, height: 300 };
        window.dispatchEvent(new Event("resize"));
        await settle();
        expect(placed()).toMatchObject({ left: "358px", top: "258px" });
        expect(saved()).toEqual(position);
        size = { width: 800, height: 600 };
        window.dispatchEvent(new Event("resize"));
        await settle();
        expect(placed()).toMatchObject({ left: "700px", top: "500px" });
    });

    it("is drawn inside the window from the start", async () => {
        world().gm.set("indicatorPosition", {
            corner: "bottom-right",
            x: 5000,
            y: -20,
        });
        await startDraggable();
        expect(placed()).toMatchObject({ right: "758px", bottom: "0px" });
    });

    it("moves when another tab moves it", async () => {
        await startDraggable();
        setFromOtherTab("indicatorPosition", {
            corner: "top-right",
            x: 30,
            y: 40,
        });
        await settle();
        expect(placed()).toMatchObject({ right: "30px", top: "40px" });
    });

    it("goes back to its default place when reset in Settings, here or in another tab", async () => {
        const position = { corner: "top-right", x: 30, y: 40 };
        world().gm.set("indicatorPosition", position);
        await startDraggable();
        await viaIndicator();
        fireEvent.click(
            inSettings().getByRole("button", { name: "Reset icon position" }),
        );
        await settle();
        expect(saved()).toBeNull();
        expect(placed()).toEqual({ left: "", right: "", top: "", bottom: "" });

        setFromOtherTab("indicatorPosition", position);
        await settle();
        expect(placed()).toMatchObject({ right: "30px", top: "40px" });
        setFromOtherTab("indicatorPosition", null);
        await settle();
        expect(placed()).toEqual({ left: "", right: "", top: "", bottom: "" });
    });

    it("is at its default place if what is stored doesn't fit", async () => {
        world().gm.set("indicatorPosition", { corner: "middle", x: 1, y: 1 });
        await startDraggable();
        expect(placed()).toEqual({ left: "", right: "", top: "", bottom: "" });
    });
});

/** Starts on `path`, linked, with a bridged item `s1` and deck N5 on Bunpro. */
async function startOn(path: string, { stubbed = true } = {}) {
    seed(path, stubbed);
    return start();
}
function seed(path: string, stubbed = true) {
    setup([{ gp: 1, next: null }]);
    if (!stubbed) world().stubs.clear();
    world().items.push({
        type: "GrammarPoint",
        id: 1,
        title: "gp1",
        slug: "s1",
    });
    world().bunproDecks["N5"] = { title: "JLPT N5", units: [] };
    history.replaceState(null, "", path);
}
const ITEM = "/grammar_points/s1";
const waitForAction = (name: string) => viWaitFor(() => action(name));
const badge = () => root().querySelector(".badge");
const panel = () => actions().querySelector(".panel");
/** Opens the row and the bridged item's panel. */
const openPanel = async () => {
    await waitForAction("In Anki ✓");
    await click(button());
    await click(action("In Anki ✓"));
    expect(panel()).not.toBeNull();
};
const go = async (path: string) => {
    history.pushState(null, "", path);
    await vi.advanceTimersByTimeAsync(500);
};
const clickPage = () => click(document.body);
const escape = async () => {
    fireEvent.keyDown(document.body, { key: "Escape" });
    await settle();
};

describe("the actions beside the indicator", () => {
    it("are only Settings on a page with no item or deck", async () => {
        await start();
        expect(isOut()).toBe(false);
        expect(button().getAttribute("aria-expanded")).toBe("false");
        await click(button());
        expect(isOut()).toBe(true);
        expect(button().getAttribute("aria-expanded")).toBe("true");
        expect(actionNames()).toEqual(["Settings"]);
        expect(badge()).toBeNull();
    });

    it("have the bridge button on an item page, and a badge once bridged", async () => {
        await startOn(ITEM);
        await waitForAction("In Anki ✓");
        await viWaitFor(() => expect(badge()).not.toBeNull());
        expect(isOut()).toBe(false);
        await click(button());
        expect(actionNames()).toEqual(["Settings", "In Anki ✓"]);
    });

    it("have no badge for an item that isn't bridged", async () => {
        await startOn(ITEM, { stubbed: false });
        await waitForAction("Bridge to Anki");
        await vi.advanceTimersByTimeAsync(100);
        expect(badge()).toBeNull();
    });

    it("have the deck's button on a deck page, and no badge", async () => {
        await startOn("/decks/N5/jlpt-n5");
        await click(button());
        expect(actionNames()).toEqual(["Settings", "Bridge deck to Anki"]);
        expect(badge()).toBeNull();
    });

    it("go on another click, and hovering does nothing", async () => {
        await start();
        fireEvent.pointerOver(button());
        fireEvent.pointerEnter(button());
        await settle();
        expect(isOut()).toBe(false);
        await click(button());
        fireEvent.pointerLeave(button());
        await settle();
        expect(isOut()).toBe(true);
        await click(button());
        expect(isOut()).toBe(false);
    });

    it("go on a click outside, not one among them", async () => {
        await startOn(ITEM, { stubbed: false });
        await waitForAction("Bridge to Anki");
        await click(button());
        await click(actions());
        expect(isOut()).toBe(true);
        await clickPage();
        expect(isOut()).toBe(false);
    });

    it("go on Escape, with the focus back on the indicator", async () => {
        await start();
        await click(button());
        fireEvent.keyDown(document.body, { key: "a" });
        await settle();
        expect(isOut()).toBe(true);
        action("Settings").focus();
        await escape();
        expect(isOut()).toBe(false);
        expect(root().activeElement).toBe(button());
    });

    it("come out on Enter, the next in line after the indicator", async () => {
        await startOn(ITEM);
        await waitForAction("In Anki ✓");
        button().focus();
        // Enter on a button: a keydown, then a click.
        fireEvent.keyDown(button(), { key: "Enter" });
        await click(button());
        expect(button().getAttribute("aria-expanded")).toBe("true");
        expect([...root().querySelectorAll("button")]).toEqual([
            button(),
            action("Settings"),
            action("In Anki ✓"),
        ]);
    });

    it("stay while a panel is open, and after it closes", async () => {
        await startOn(ITEM);
        await waitForAction("In Anki ✓");
        await click(button());
        await click(action("In Anki ✓"));
        expect(panel()?.textContent).toContain("gp1 in Anki");
        await clickPage();
        expect(isOut()).toBe(true);
        await click(action("Close"));
        expect(panel()).toBeNull();
        expect(isOut()).toBe(true);
        await clickPage();
        expect(isOut()).toBe(false);
    });

    it("close the panel on a click on its button, which stays", async () => {
        await startOn(ITEM);
        await openPanel();
        expect(actionNames()).toEqual(["Settings", "In Anki ✓"]);
        await click(action("In Anki ✓"));
        expect(panel()).toBeNull();
        expect(isOut()).toBe(true);
        expect(actionNames()).toEqual(["Settings", "In Anki ✓"]);
    });

    it.each([
        ["Escape", escape],
        ["another click on the indicator", () => click(button())],
        ["choosing Settings", () => click(action("Settings"))],
    ])("take the panel with them on %s", async (_, put) => {
        await startOn(ITEM);
        await openPanel();
        await put();
        expect(isOut()).toBe(false);
        expect(panel()).toBeNull();
        await click(button());
        expect(panel()).toBeNull();
        expect(actionNames()).toEqual(["Settings", "In Anki ✓"]);
    });

    it("take the panel with them when the indicator is dragged", async () => {
        seed(ITEM);
        await startDraggable();
        await openPanel();
        await pointer("pointerDown", 34, 544);
        await pointer("pointerMove", 44, 544);
        expect(isOut()).toBe(false);
        expect(panel()).toBeNull();
        await pointer("pointerUp", 44, 544);
        // The click after a drag is none: the next press is one.
        fireEvent.keyDown(button(), { key: "Enter" });
        await click(button());
        expect(isOut()).toBe(true);
        expect(panel()).toBeNull();
    });

    it("don't open a panel on a row put away before its answer came", async () => {
        await startOn("/decks/N5/jlpt-n5");
        await click(button());
        action("Bridge deck to Anki").click();
        await escape();
        await viWaitFor(() =>
            expect(action("Bridge deck to Anki").hasAttribute("disabled")).toBe(
                false,
            ),
        );
        expect(panel()).toBeNull();
        await click(button());
        expect(panel()).toBeNull();
        // What arrived is kept for the button.
        await click(action("Bridge deck to Anki"));
        expect(panel()?.textContent).toContain("Bridge JLPT N5 to Anki");
    });

    it("show a change found on creating only on a row still out", async () => {
        await startOn(ITEM, { stubbed: false });
        await waitForAction("Bridge to Anki");
        await click(button());
        await click(action("Bridge to Anki"));
        review(1).streak = 7;
        action("Create stub").click();
        await escape();
        await waitForAction("Bridge to Anki");
        await click(button());
        expect(panel()).toBeNull();
        await click(action("Bridge to Anki"));
        expect(panel()?.textContent).toContain("Changed on Bunpro");
    });

    it("show a red dot for an item that failed to load, until Try again succeeds", async () => {
        world().failPaths.set("/reviews/hydrate_reviewables", 503);
        await startOn(ITEM);
        await viWaitFor(() =>
            expect(badge()?.getAttribute("class")).toBe("badge error"),
        );
        expect(isOut()).toBe(false);
        await click(button());
        expect(panel()).toBeNull();
        const failed = action("Bridge error");
        expect(failed.title).toContain("503");
        expect(failed.querySelector(".lucide-link-broken")).not.toBeNull();
        await click(failed);
        expect(panel()?.textContent).toContain("503");
        await click(action("Close"));
        expect(panel()).toBeNull();
        expect(badge()?.getAttribute("class")).toBe("badge error");

        await click(action("Bridge error"));
        world().failPaths.clear();
        await click(action("Try again"));
        await viWaitFor(() =>
            expect(badge()?.getAttribute("class")).toBe("badge bridged"),
        );
    });

    it("show a red dot for a deck that failed, until it succeeds or the page changes", async () => {
        world().failPaths.set("/decks/N5", 500);
        await startOn("/decks/N5/jlpt-n5");
        await click(button());
        expect(badge()).toBeNull();
        await click(action("Bridge deck to Anki"));
        await viWaitFor(() =>
            expect(badge()?.getAttribute("class")).toBe("badge error"),
        );
        expect(panel()?.textContent).toContain("500");
        await click(action("Close"));
        expect(panel()).toBeNull();
        expect(badge()).not.toBeNull();

        world().failPaths.clear();
        await click(action("Bridge error"));
        await click(action("Try again"));
        await viWaitFor(() =>
            expect(panel()?.textContent).toContain("Nothing to bridge"),
        );
        await viWaitFor(() => expect(badge()).toBeNull());

        world().failPaths.set("/decks/N5", 500);
        await click(action("Close"));
        await click(action("Bridge deck to Anki"));
        await viWaitFor(() => expect(badge()).not.toBeNull());
        await go("/dashboard");
        await viWaitFor(() => expect(badge()).toBeNull());
    });

    it.each([ITEM, "/decks/N5/jlpt-n5"])(
        "have no bridge button on %s while not linked",
        async (path) => {
            seed(path);
            await start(false);
            await vi.advanceTimersByTimeAsync(100);
            await click(button());
            expect(actionNames()).toEqual(["Settings"]);
            expect(badge()).toBeNull();
        },
    );

    it("put the panel beside the page, changing nothing of the page's", async () => {
        const { article } = addHint();
        const before = article.outerHTML;
        await startOn(ITEM);
        await openPanel();
        expect(article.outerHTML).toBe(before);
    });

    it("lose the badge on unbridging", async () => {
        await startOn(ITEM);
        await waitForAction("In Anki ✓");
        await click(button());
        await click(action("In Anki ✓"));
        await click(action("Unbridge…"));
        await click(action("Delete stub"));
        await waitForAction("Bridge to Anki");
        await viWaitFor(() => expect(badge()).toBeNull());
    });

    it("follow the page: another one puts them away, closes the panel and changes the button", async () => {
        await startOn(ITEM);
        await waitForAction("In Anki ✓");
        await click(button());
        await click(action("In Anki ✓"));
        await go("/decks/N5/jlpt-n5");
        expect(isOut()).toBe(false);
        expect(panel()).toBeNull();
        expect(actionNames()).toEqual(["Settings", "Bridge deck to Anki"]);
        await viWaitFor(() => expect(badge()).toBeNull());

        await click(button());
        await go("/decks/my_decks");
        expect(isOut()).toBe(false);
        expect(actionNames()).toEqual(["Settings"]);

        await click(button());
        await go("/dashboard");
        expect(isOut()).toBe(false);
    });

    it("hide while the indicator is dragged", async () => {
        await startDraggable();
        await click(button());
        await pointer("pointerDown", 34, 544);
        await pointer("pointerMove", 44, 544);
        expect(isOut()).toBe(false);
        await pointer("pointerUp", 44, 544);
        await click(button());
        expect(isOut()).toBe(false);
    });

    it.each([
        ["top-left", { left: "80px", top: "40px" }, "712px", "502px"],
        ["top-right", { right: "80px", top: "40px" }, "712px", "502px"],
        ["bottom-left", { left: "80px", bottom: "40px" }, "712px", "502px"],
        ["bottom-right", { right: "80px", bottom: "40px" }, "712px", "502px"],
    ])(
        "are placed toward the page from the %s corner",
        async (corner, style, maxWidth, room) => {
            world().gm.set("indicatorPosition", { corner, x: 30, y: 40 });
            await startDraggable();
            expect(actions().className).toBe(
                `actions ${corner.replace("-", " ")}`,
            );
            expect(actions().style).toMatchObject({
                left: "auto",
                right: "auto",
                top: "auto",
                bottom: "auto",
                ...style,
                maxWidth,
            });
            expect(actions().style.getPropertyValue("--room")).toBe(room);
        },
    );

    it("are left to the stylesheet by the indicator's default place", async () => {
        await start();
        expect(actions().className).toBe("actions bottom left");
        expect(actions().getAttribute("style")).toBeNull();
    });
});

describe("syncing's reports", () => {
    // Real timers: the fake storage and requests take a few.
    beforeEach(() => {
        vi.useRealTimers();
        vi.useFakeTimers({ toFake: ["Date", "setInterval"], now: NOW });
    });
    const sync = async () => {
        setup([{ gp: 45, isDue: true, next: NOW + D }]);
        const storage = await import("@/storage");
        storage.saveLink(LINK, { quiet: true });
        vi.spyOn(console, "info").mockImplementation(() => {});
        return import("@/bridge/syncDue");
    };

    it("show syncing while a sync or an answer flush runs", async () => {
        setup([{ gp: 45, isDue: true, next: NOW + D }]);
        await start();
        const { syncDue } = await import("@/bridge/syncDue");
        const run = syncDue();
        await viWaitFor(() => expect(state()).toBe("indicator syncing"));
        await run;
        await viWaitFor(() => expect(state()).toBe("indicator synced"));
        expect(label()).toMatch(/^Synced with Anki at /);

        const { flushPending } = await import("@/bridge/forward");
        const flush = flushPending();
        await viWaitFor(() => expect(state()).toBe("indicator syncing"));
        await flush;
    });

    it("log an automatic run's ok reports, and show nothing on the page", async () => {
        const { syncDue } = await sync();
        const reports = await syncDue();
        expect(reports.map((r) => r.kind)).toEqual(["ok"]);
        expect(console.info).toHaveBeenCalledWith(
            expect.stringContaining("Reason: due in Anki."),
        );
        expect(host()).toBeNull();
    });

    it("log all of a manual run's reports", async () => {
        const { syncDue } = await sync();
        await syncDue({ manual: true });
        expect(await logged()).toEqual([
            expect.stringMatching(/^ok: \w+: stage .* Reason: due in Anki\.$/),
        ]);
    });

    it("log a failed manual run as an error", async () => {
        const { syncDue } = await sync();
        world().ankiDown = true;
        await syncDue({ manual: true });
        expect(await logged()).toEqual([
            "error: Couldn't sync: Can't reach AnkiConnect. Is Anki running with AnkiConnect installed?",
        ]);
    });
});

describe("its place", () => {
    it("stays in the corner, even with Bunpro's hint button on the page", async () => {
        addHint();
        await start();
        const { style } = button();
        expect([style.left, style.bottom]).toEqual(["", ""]);
    });

    it("changes nothing in the page's own elements", async () => {
        const { article } = addHint();
        const before = document.body.innerHTML;
        await start();
        const after = [...document.body.children].filter(
            (child) => !child.id.startsWith("bunpro-fsrs"),
        );
        expect(after.map((c) => c.outerHTML).join("")).toBe(before);
        expect(article.outerHTML).toContain("<button>");
    });
});

describe("shadow hosts", () => {
    it("are isolated, so their z-index doesn't mix with Bunpro's", async () => {
        const { mountShadow } = await import("@/ui/page");
        const plain = mountShadow("bunpro-fsrs-a", document.createElement("p"));
        expect(plain.style.isolation).toBe("isolate");
        expect(plain.style.position).toBe("relative");
        expect(plain.style.zIndex).toBe("2147483000");
        await start();
        expect(host()?.style.isolation).toBe("isolate");
    });
});
