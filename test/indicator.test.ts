// @vitest-environment happy-dom
// @vitest-environment-options {"url": "https://bunpro.jp/dashboard"}
/**
 * The status indicator and the notices above it: one corner on every Bunpro
 * page, and what it shows for what the script is doing.
 */
import { cleanup } from "@testing-library/preact";
import { render } from "preact";
import {
    afterEach,
    beforeAll,
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from "vitest";

import { D, resetWorld, setup, world } from "./fakes/world";

// The real notices (the other tests mock them and read what was told).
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

// The icon library is large: the first load, in a busy run, is slow.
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
    const slot = host()?.shadowRoot?.querySelector(".corner")?.lastElementChild;
    if (slot) render(null, slot);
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
    if (!shadow) throw new Error("no corner");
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
const noticeTexts = () =>
    [...root().querySelectorAll(".notice")].map(
        (n) => `${n.className}: ${n.querySelector(".text")?.textContent}`,
    );
const click = (selector: string, index = 0) =>
    root().querySelectorAll<HTMLElement>(selector)[index]?.click();
const settle = () => vi.advanceTimersByTimeAsync(0);

async function start(sync: () => void = () => {}, linked = true) {
    const storage = await import("@/storage");
    if (linked) storage.saveLink(LINK, { quiet: true });
    const { mountIndicator } = await import("@/ui/indicatorMount");
    mountIndicator(sync);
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
        const { storage } = await start(() => {}, false);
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

    it("counts the warnings and errors shown, and follows them being dismissed", async () => {
        vi.spyOn(console, "info").mockImplementation(() => {});
        await start();
        const { notify } = await import("@/ui/notice");
        notify("warn", "Not synced: gp1");
        notify("warn", "Not synced: gp2");
        await settle();
        expect(state()).toBe("indicator warning");
        expect(label()).toBe("2 warnings");

        notify("error", "Couldn't sync: Anki");
        await settle();
        expect(state()).toBe("indicator error");
        expect(label()).toBe("1 error, 2 warnings");

        click(".close", 2);
        await settle();
        expect(state()).toBe("indicator warning");
        expect(label()).toBe("2 warnings");

        click(".dismiss-all");
        await settle();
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

    it("runs a manual sync when clicked", async () => {
        const sync = vi.fn();
        await start(sync);
        button().click();
        expect(sync).toHaveBeenCalledTimes(1);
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
        mountIndicator(() => {});
        expect(host()).toBeNull();
        document.documentElement.append(body);
        document.dispatchEvent(new Event("DOMContentLoaded"));
        await settle();
        expect(state()).toBe("indicator synced");
    });
});

describe("the notices above the indicator", () => {
    const load = async () => {
        const info = vi.spyOn(console, "info").mockImplementation(() => {});
        const { notify } = await import("@/ui/notice");
        return { notify, info };
    };

    it("show warnings and errors, and leave the rest to the console", async () => {
        const { notify, info } = await load();
        notify("ok", "Moved 1 item");
        expect(info).toHaveBeenCalledWith("[bunpro-fsrs] Moved 1 item");
        expect(host()).toBeNull();
        notify("warn", "Anki is closed");
        notify("error", "Couldn't sync");
        expect(info).toHaveBeenCalledWith("[bunpro-fsrs] Anki is closed");
        expect(noticeTexts()).toEqual([
            "notice warn: Anki is closed",
            "notice error: Couldn't sync",
        ]);
    });

    it("show an ok one the user asked for", async () => {
        const { notify } = await load();
        notify("ok", "No bridged items to sync.", { show: true });
        expect(noticeTexts()).toEqual(["notice ok: No bridged items to sync."]);
    });

    it("stay until closed, with Dismiss all from two on", async () => {
        const { notify } = await load();
        notify("warn", "One");
        expect(root().querySelector(".dismiss-all")).toBeNull();
        notify("warn", "One");
        notify("error", "Three");
        expect(root().querySelectorAll(".dismiss-all")).toHaveLength(1);
        vi.advanceTimersByTime(60_000);
        expect(noticeTexts()).toHaveLength(3);
        const close = root().querySelector(".close");
        expect(close?.getAttribute("aria-label")).toBe("Dismiss");

        click(".close", 0);
        click(".close", 0);
        expect(root().querySelector(".dismiss-all")).toBeNull();
        expect(noticeTexts()).toEqual(["notice error: Three"]);
        notify("warn", "Four");
        click(".dismiss-all");
        expect(noticeTexts()).toEqual([]);
    });

    it("sit in the same column as the indicator, above it", async () => {
        const { notify } = await load();
        await start();
        notify("warn", "Above");
        const column = root().querySelector(".corner");
        expect([...(column?.children ?? [])].map((c) => c.className)).toEqual([
            "notices",
            "",
        ]);
        expect(column?.children[1]?.querySelector(".indicator")).not.toBeNull();
    });

    it("only log before the page has a body", async () => {
        const { notify, info } = await load();
        const body = document.body;
        body.remove();
        notify("warn", "Early");
        document.documentElement.append(body);
        expect(info).toHaveBeenCalledWith("[bunpro-fsrs] Early");
        expect(host()).toBeNull();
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
        await vi.waitFor(() => expect(state()).toBe("indicator syncing"));
        await run;
        await vi.waitFor(() => expect(state()).toBe("indicator synced"), {
            timeout: 2000,
        });
        expect(label()).toMatch(/^Synced with Anki at /);

        const { flushPending } = await import("@/bridge/forward");
        const flush = flushPending();
        await vi.waitFor(() => expect(state()).toBe("indicator syncing"));
        await flush;
    });

    it("keep an automatic run's ok reports to the console", async () => {
        const { syncDue } = await sync();
        const reports = await syncDue();
        expect(reports.map((r) => r.kind)).toEqual(["ok"]);
        expect(console.info).toHaveBeenCalledWith(
            expect.stringContaining("Made 1 item due"),
        );
        expect(host()).toBeNull();
    });

    it("show all of a manual run's reports", async () => {
        const { syncDue } = await sync();
        await syncDue({ manual: true });
        expect(noticeTexts()).toEqual([
            expect.stringMatching(/^notice ok: Made 1 item due/),
        ]);
    });

    it("show a failed manual run as an error", async () => {
        const { syncDue } = await sync();
        world().ankiDown = true;
        await syncDue({ manual: true });
        expect(noticeTexts()).toEqual([
            "notice error: Couldn't sync: Can't reach AnkiConnect. Is Anki running with AnkiConnect installed?",
        ]);
    });
});

describe("its place", () => {
    it("stays in the corner, even with Bunpro's hint button on the page", async () => {
        addHint();
        await start();
        const { style } = root().querySelector(".corner") as HTMLElement;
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
