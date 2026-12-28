// @vitest-environment happy-dom
/** Settings: setting up (Create new, Link existing), the linked deck, syncing, unlinking. */
import {
    cleanup,
    fireEvent,
    render,
    screen,
    waitFor,
} from "@testing-library/preact";
import { IDBObjectStore } from "fake-indexeddb";
import { h } from "preact";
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
import { holdAnki, resetWorld, review, setup, world } from "./fakes/world";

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

let storage: typeof import("@/storage");
let closed = 0;

// The first load of everything it imports, in a busy run, is slow.
beforeAll(async () => {
    await import("@/ui/Settings");
}, 60_000);

beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    resetWorld();
    vi.resetModules();
    closed = 0;
    storage = await import("@/storage");
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.doUnmock("@/anki/link");
    document.cookie = "frontend_api_token=test";
});

async function open(link: Partial<typeof LINK> | null = LINK) {
    if (link) storage.saveLink({ ...LINK, ...link }, { quiet: true });
    const { Settings } = await import("@/ui/Settings");
    render(h(Settings, { onClose: () => closed++ }));
}

const button = (name: string | RegExp) => screen.findByRole("button", { name });
const click = async (name: string | RegExp) => {
    fireEvent.click(await button(name));
};
const text = () => document.body.textContent;
const openTab = (name: string | RegExp) =>
    fireEvent.click(screen.getByRole("tab", { name }));
const tabs = () => screen.queryAllByRole("tab").map((tab) => tab.textContent);
const field = (label: string) =>
    screen.getByLabelText<HTMLInputElement & HTMLSelectElement>(label);
const type = (label: string, value: string) =>
    fireEvent.input(field(label), { target: { value } });
/** Create: the form's submit button (happy-dom doesn't submit on its click). */
const create = async () => {
    const form = (await button("Create")).closest("form");
    if (!form) throw new Error("no form");
    fireEvent.submit(form);
};
/** Waits until the whole text has `part` (for text split across elements). */
const see = (part: string) =>
    waitFor(() => {
        expect(text()).toContain(part);
    });
/** The deck group's terms and what each says. */
const deck = () =>
    [...document.querySelectorAll("dt")].map((term) => [
        term.textContent,
        term.nextElementSibling?.textContent,
    ]);
const seeDeck = (deckId: number, noteTypeId?: number) =>
    waitFor(() => {
        expect(deck()).toContainEqual(["Deck", `did:${deckId}`]);
        if (noteTypeId !== undefined)
            expect(deck()).toContainEqual(["Note type", `mid:${noteTypeId}`]);
    });
/** The text of what `element` is described by. */
const description = (element: Element) =>
    document.getElementById(element.getAttribute("aria-describedby") ?? "")
        ?.textContent;
const syncButton = () =>
    screen.getByRole<HTMLButtonElement>("button", { name: "Sync now" });
const signOut = () => {
    document.cookie =
        "frontend_api_token=; expires=Thu, 01 Jan 1970 00:00:00 GMT";
};

describe("Create new", () => {
    it("fills in defaults, refuses a taken name, then creates and links", async () => {
        await open(null);
        expect(text()).toContain("Checking Anki…");
        await button("Create");
        expect(field("Deck name").value).toBe("Bunpro");
        expect(field("Note type name").value).toBe("Bunpro stub");
        expect(field("Desired retention").value).toBe("0.9");
        await create();
        expect(
            await screen.findByText(
                'Note type "Bunpro stub" already exists. Choose another name.',
            ),
        ).toBeTruthy();
        type("Note type name", "Stub 2");
        type("Desired retention", "0.85");
        await create();
        await seeDeck(1, 4);
        expect(deck()).toContainEqual(["Bunpro account", "user1"]);
        expect(storage.loadLink()).toMatchObject({ noteTypeName: "Stub 2" });
        expect(world().presets.get(2)?.desiredRetention).toBe(0.85);
    });

    it("takes the retention of the preset chosen to clone", async () => {
        const w = world();
        w.presets.set(2, {
            id: 2,
            name: "Fast",
            new: { delays: [1], perDay: 20 },
            rev: { perDay: 200 },
            lapse: { delays: [10] },
            desiredRetention: 0.8500000238,
        });
        w.decks["Other"] = 5;
        w.deckPresets["Other"] = 2;
        await open(null);
        await button("Create");
        fireEvent.change(field("Clone preset"), { target: { value: "2" } });
        await waitFor(() => {
            expect(field("Desired retention").value).toBe("0.85");
        });
        fireEvent.change(field("Clone preset"), { target: { value: "99" } });
        expect(field("Desired retention").value).toBe("0.85");
    });

    it("clones the first preset when Default isn't used", async () => {
        const w = world();
        w.presets.set(2, {
            ...structuredClone(w.presets.get(1)),
            id: 2,
            name: "Mine",
        } as never);
        w.deckPresets = { Default: 2, Bunpro: 2 };
        await open(null);
        await button("Create");
        expect(field("Clone preset").value).toBe("2");
    });

    it("warns about Master+, and goes on without the warning if Bunpro can't say", async () => {
        world().masterPlus.grammar = true;
        await open(null);
        expect(
            await screen.findByText(/Master\+ is on for grammar/),
        ).toBeTruthy();
        expect(text()).toContain("is past 176 days");
        cleanup();
        storage.stageRule.save("earlier");
        await open(null);
        expect(await screen.findByText(/730 days or more/)).toBeTruthy();
        cleanup();
        world().failPaths.set("/user/advanced_settings", 500);
        await open(null);
        await button("Create");
        expect(text()).not.toContain("Master+");
    });

    it("needs Bunpro and Anki, and can try again", async () => {
        signOut();
        await open(null);
        expect(
            await screen.findByText("Sign in to Bunpro first."),
        ).toBeTruthy();
        document.cookie = "frontend_api_token=test";
        world().permission = "denied";
        await click("Try again");
        expect(
            await screen.findByText(/AnkiConnect denied this script access/),
        ).toBeTruthy();
        expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
        await click("Close");
        expect(closed).toBe(1);
    });

    it("shows a check that failed as a problem", async () => {
        await open(null);
        await button("Create");
        type("Deck name", "Default");
        type("Note type name", "Stub 2");
        world().before.findCards = () => {
            throw new Error("busy");
        };
        await create();
        expect(
            await screen.findByText("AnkiError: AnkiConnect findCards: busy"),
        ).toBeTruthy();
    });

    it("shows what was done before a failure, and starts over", async () => {
        await open(null);
        await button("Create");
        type("Note type name", "Stub 2");
        world().before.createModel = () => {
            throw new Error("name taken");
        };
        await create();
        expect(
            await screen.findByText(
                "AnkiError: AnkiConnect createModel: name taken",
            ),
        ).toBeTruthy();
        expect(text()).toContain('Created preset "Bunpro".');
        expect(text()).toContain("Undid the changes made so far.");
        await click("Start over");
        await button("Create");
        cleanup();
        world().before.createModel = () => {
            throw new Error("name taken");
        };
        await open(null);
        await button("Create");
        type("Note type name", "Stub 3");
        await create();
        await click("Close");
        expect(closed).toBe(1);
    });
});

describe("Link existing", () => {
    async function linkTab() {
        await open(null);
        fireEvent.click(
            await screen.findByRole("tab", { name: "Link existing" }),
        );
    }

    it("checks the deck of stubs and links it", async () => {
        setup([
            { gp: 1, next: null },
            { gp: 2, next: null },
            { gp: 3, next: null },
        ]);
        review(2).id = 99; // a new review
        world().reviews.delete(3); // removed from reviews
        await linkTab();
        await click("Check");
        expect(await screen.findByText(/3 stubs, note type/)).toBeTruthy();
        expect(text()).toContain(
            "Bunpro: 1/3 reviews found, 1 with a new review (the next sync updates them), 1 missing",
        );
        expect(text()).toContain("Stubs without a review");
        expect(text()).toContain("1 stub has no review in this account");
        await click("Link");
        await seeDeck(1, 2);
    });

    it("refuses a deck it can't link, and goes back", async () => {
        Reflect.deleteProperty(world().noteTypes, "Bunpro stub");
        await linkTab();
        await click("Check");
        expect(await screen.findByText(/has no stub notes/)).toBeTruthy();
        expect(((await button("Link")) as HTMLButtonElement).disabled).toBe(
            true,
        );
        await click("Back");
        await button("Check");
        fireEvent.click(await screen.findByRole("tab", { name: "Create new" }));
        await button("Create");
    });

    it("picks the first deck when none is called Bunpro, and can pick none", async () => {
        world().decks = { Default: 9 };
        await linkTab();
        await button("Check");
        expect(field("Deck").value).toBe("9");
        fireEvent.change(field("Deck"), { target: { value: "7" } });
        await click("Check");
        expect(text()).toContain("Pick the deck with your stubs");
        cleanup();
        world().decks = {};
        await linkTab();
        expect(((await button("Check")) as HTMLButtonElement).disabled).toBe(
            true,
        );
    });

    it("shows a check that failed", async () => {
        await linkTab();
        world().before.findNotes = () => {
            throw new Error("busy");
        };
        await click("Check");
        expect(
            await screen.findByText("AnkiError: AnkiConnect findNotes: busy"),
        ).toBeTruthy();
    });

    it("shows a link that failed", async () => {
        vi.doMock("@/anki/link", async (actual) => ({
            ...(await actual<typeof import("@/anki/link")>()),
            link: () => Promise.reject(new Error("can't link")),
        }));
        setup([{ gp: 1, next: null }]);
        await linkTab();
        await click("Check");
        await click("Link");
        expect(await screen.findByText("Error: can't link")).toBeTruthy();
    });

    it("needs Bunpro and Anki", async () => {
        signOut();
        await linkTab();
        expect(
            await screen.findByText("Sign in to Bunpro first."),
        ).toBeTruthy();
        document.cookie = "frontend_api_token=test";
        world().permission = "denied";
        await click("Try again");
        expect(
            await screen.findByText(/AnkiConnect denied this script access/),
        ).toBeTruthy();
        expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
        await click("Close");
        expect(closed).toBe(1);
    });
});

describe("linked", () => {
    it("shows the link, with its account", async () => {
        await open();
        expect(screen.getByRole("group", { name: "Anki deck" })).toBeTruthy();
        expect(deck()).toEqual([
            ["Bunpro account", "user1"],
            ["Deck", "did:1"],
            ["Note type", "mid:2"],
        ]);
        expect(text()).toContain(
            "Don't study this deck in Anki: its answers come from Bunpro.",
        );
    });

    it("shows the link, without an account for old links", async () => {
        await open({ bunproUsername: undefined } as never);
        expect(deck()).toEqual([
            ["Deck", "did:1"],
            ["Note type", "mid:2"],
        ]);
        await click("Close");
        expect(closed).toBe(1);
    });

    it("sets up again, or goes back", async () => {
        await open();
        await click("Set up again");
        await click("Cancel");
        await button("Set up again");
    });

    it("bridges new lessons of the types ticked", async () => {
        await open();
        const group = screen.getByRole("group", {
            name: "Bridge new lessons automatically",
        });
        expect(description(group)).toBe(
            "For lessons from now on. Bridge earlier items from their page or deck.",
        );
        const grammar = screen.getByRole<HTMLInputElement>("checkbox", {
            name: "Grammar",
        });
        expect(grammar.checked).toBe(false);
        fireEvent.click(grammar);
        expect(storage.loadAutoBridge()).toMatchObject({ GrammarPoint: true });
        fireEvent.click(screen.getByLabelText("Vocab"));
        expect(storage.loadAutoBridge()).toEqual({
            GrammarPoint: true,
            Vocab: true,
        });
    });

    it("shows the stage rule, Later by default, and saves the other", async () => {
        await open();
        const group = screen.getByRole("radiogroup", { name: "Bunpro stage" });
        expect(description(group)).toBe(
            "For items whose Anki interval is between two stages. Applies within the hour.",
        );
        const later = screen.getByRole<HTMLInputElement>("radio", {
            name: "Later",
        });
        const earlier = screen.getByRole<HTMLInputElement>("radio", {
            name: "Earlier",
        });
        expect(description(later)).toBe(
            "The next longer stage. If the script stops, items come back around Anki's date or later.",
        );
        expect(description(earlier)).toBe(
            "The next shorter stage. If the script stops, items come back around Anki's date or earlier. Moves more items on Bunpro.",
        );
        expect([later.checked, earlier.checked]).toEqual([true, false]);
        fireEvent.click(earlier);
        expect(storage.stageRule.load()).toBe("earlier");
        expect([later.checked, earlier.checked]).toEqual([false, true]);
        fireEvent.click(later);
        expect(storage.stageRule.load()).toBe("later");
    });

    const HOLD = "Pre-session sync timeout";
    const commit = (value: string) =>
        fireEvent.change(field(HOLD), { target: { value } });

    it("shows the stored session hold, and saves a change once committed", async () => {
        storage.sessionHoldSeconds.save(12);
        await open();
        expect(description(field(HOLD))).toBe(
            "Maximum seconds to sync due items before a review session. Each mismatch takes 1–2. Applies on the next page load.",
        );
        expect(field(HOLD).value).toBe("12");
        type(HOLD, "3");
        expect(storage.sessionHoldSeconds.load()).toBe(12);
        commit("30");
        expect(storage.sessionHoldSeconds.load()).toBe(30);
        expect(field(HOLD).value).toBe("30");
    });

    it.each([
        ["61", 61],
        ["3600", 3600],
        ["1e300", Number.MAX_SAFE_INTEGER],
        ["-3", 0],
        ["7.6", 8],
        ["0", 0],
    ])(
        "saves a session hold of %s as %i, and shows that",
        async (typed, saved) => {
            await open();
            commit(typed);
            expect(storage.sessionHoldSeconds.load()).toBe(saved);
            expect(field(HOLD).value).toBe(String(saved));
        },
    );

    it("restores the saved session hold when the field is left empty", async () => {
        storage.sessionHoldSeconds.save(12);
        await open();
        commit("");
        expect(storage.sessionHoldSeconds.load()).toBe(12);
        expect(field(HOLD).value).toBe("12");
    });

    it("shows the stored stage rule", async () => {
        storage.stageRule.save("earlier");
        await open();
        expect(
            screen.getByRole<HTMLInputElement>("radio", { name: "Earlier" })
                .checked,
        ).toBe(true);
    });

    it("shows the experiments, all on, and saves a toggle", async () => {
        await open();
        openTab("Experiments");
        const group = screen.getByRole("group", {
            name: "Recover answers given elsewhere",
        });
        expect(description(group)).toBe(
            "On another device or in the app. With one off, those answers don't reach Anki, and Anki keeps its schedule.",
        );
        const switches = [
            ["From unfinished wrap-ups", "Exact times of misses are lost."],
            [
                "From the last session",
                "Exact times and repeated misses are lost.",
            ],
            [
                "From the last 24 hours",
                "Exact times and repeated misses are lost.",
            ],
            ["Older than 24 hours", "Exact times, number and order are lost."],
        ];
        const boxes = switches.map(([name = ""]) =>
            screen.getByRole<HTMLInputElement>("checkbox", { name }),
        );
        expect(boxes.map(description)).toEqual(
            switches.map(([, lost]) => lost),
        );
        expect(boxes.map((box) => box.checked)).toEqual([
            true,
            true,
            true,
            true,
        ]);
        fireEvent.click(boxes[2] as HTMLInputElement);
        expect(storage.loadExperiments()).toEqual({
            wrapups: true,
            lastSession: true,
            last24h: false,
            older: true,
        });
    });

    it.each([
        [0, "0 seconds ago"],
        [1e3, "1 second ago"],
        [30e3, "30 seconds ago"],
        [60e3, "1 minute ago"],
        [5 * 60e3, "5 minutes ago"],
        [3600e3, "1 hour ago"],
        [3 * 3600e3, "3 hours ago"],
        [86400e3, "1 day ago"],
        [2 * 86400e3, "2 days ago"],
    ])("says when it last synced: %i ms → %s", async (ago, said) => {
        storage.lastSyncRunAt.save(NOW - ago);
        await open();
        expect(screen.getByText(/^Last synced/).textContent).toBe(
            `Last synced ${said}`,
        );
    });

    it("links to how syncing works", async () => {
        await open();
        const how = screen.getByRole("link", { name: "How it works" });
        expect(how.getAttribute("href")).toBe(
            "https://github.com/juchym/bunpro-fsrs#things-to-know",
        );
    });

    it("syncs now and shows what it found, and keeps the time current", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setInterval"], now: NOW });
        // gp1 is gone from Bunpro (a warning); gp2 is due in Anki (made due).
        setup([
            { gp: 1, next: null },
            { gp: 2, next: NOW + 86400e3, isDue: true },
        ]);
        world().reviews.delete(1);
        await open();
        expect(text()).toContain("Not synced yet");
        await click("Sync now");
        const gone = await screen.findByText(/not found on Bunpro/);
        expect(gone.className).toBe("error");
        await see("Changed 1 item: see the Log.");
        expect(text()).toContain("Last synced 0 seconds ago");
        vi.setSystemTime(NOW + 120e3);
        vi.advanceTimersByTime(1000);
        await see("Last synced 2 minutes ago");
    });

    it("shows a failed sync in the error colour", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setInterval"], now: NOW });
        setup([{ gp: 1, next: NOW + 86400e3, isDue: true }]);
        world().failSet.add(10);
        await open();
        await click("Sync now");
        const failed = await screen.findByText(
            /gp1: not moved to stage 7\. Reason: /,
        );
        expect(failed.className).toBe("error");
    });

    it.each([
        {
            name: "moves an item",
            item: { gp: 1, isDue: true, next: NOW + 86400e3 },
            fails: false,
            kind: "ok",
            said: /^Changed 1 item: see the Log\.$/,
            logged: /^gp1: stage 5 → 7, .* Reason: due in Anki\.$/,
        },
        {
            name: "finds nothing to change",
            item: { gp: 1, due: 1003, goodIvl: 4, next: NOW + 3 * 86400e3 },
            fails: false,
            kind: "ok",
            said: /^Nothing to change: /,
            logged: /^Nothing to change: /,
        },
        {
            name: "fails",
            item: { gp: 1, isDue: true, next: NOW + 86400e3 },
            fails: true,
            kind: "error",
            said: /^Couldn't sync: .*503/,
            logged: /^Couldn't sync: .*503/,
        },
    ])(
        "shows and logs once a manual sync that $name",
        async ({ item, fails, kind, said, logged }) => {
            vi.spyOn(console, "warn").mockImplementation(() => {});
            setup([item]);
            if (fails)
                world().failPaths.set("/reviews/hydrate_reviewables", 503);
            await open();
            await click("Sync now");
            expect(await screen.findAllByText(said)).toHaveLength(1);
            expect(world().notices.map((n) => n.kind)).toEqual([kind]);
            expect(world().notices[0]?.text).toMatch(logged);
        },
    );

    it("points to the Log after a manual sync that only recovers answers", async () => {
        setup([
            {
                gp: 1,
                studied: 11,
                acc: 90,
                counts: "10/1",
                due: 1003,
                next: NOW + 3 * 86400e3,
            },
        ]);
        await open();
        await click("Sync now");
        await see("Found answers given elsewhere: see the Log.");
        // Settings' own line: the Log has the answers.
        expect(world().notices.map((n) => n.text)).toEqual([
            expect.stringMatching(
                /^gp1: Good sent to Anki → review, .* Reason: 1 review on another device, older than 24 hours \(Correct\); time unknown\.$/,
            ),
            expect.stringMatching(/^gp1: stage .* Reason: /),
        ]);
    });

    it("syncs a newly linked deck while open, from no earlier sync", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setInterval"], now: NOW });
        const listen = vi.spyOn(window, "addEventListener");
        storage.saveLink(LINK, { quiet: true });
        const { watchSyncDue, syncsSettled } = await import("@/bridge/syncDue");
        watchSyncDue();
        await syncsSettled();
        storage.lastSyncRunAt.save(NOW - 120e3);
        await open();
        expect(text()).toContain("Last synced 2 minutes ago");
        await click("Unlink…");
        await click("Unlink");
        await button("Create");
        type("Note type name", "Stub 2");
        // Held from the link on, not while the deck is created.
        let held: ReturnType<typeof holdAnki> | undefined;
        storage.onLinkChanged(() => (held ??= holdAnki("findCards")));
        await create();
        await see("Not synced yet");
        await held?.asked;
        vi.advanceTimersByTime(1000);
        await see("Syncing…");
        expect(syncButton().disabled).toBe(true);
        held?.release();
        await syncsSettled();
        vi.advanceTimersByTime(1000);
        // The new run started a tick before the last one.
        await see("Last synced 2 seconds ago");
        expect(syncButton().disabled).toBe(false);
        // The watcher stays on the window all these tests share.
        for (const [type, listener] of listen.mock.calls)
            window.removeEventListener(type, listener);
    });

    it("shows a sync another tab is running", async () => {
        // Replies wait for the clock, so the sync stays running.
        vi.useFakeTimers({ toFake: ["Date", "setTimeout"], now: NOW });
        setup([{ gp: 1, next: null }]);
        storage.saveLink(LINK, { quiet: true });
        const { syncDue, syncRunning } = await import("@/bridge/syncDue");
        const running = syncDue({ manual: true });
        while (!syncRunning()) await vi.advanceTimersByTimeAsync(1);
        await open();
        expect(syncButton().disabled).toBe(true);
        expect(syncButton().classList).toContain("running");
        expect(text()).toContain("Syncing…");
        // The sync reads its queue from IndexedDB between replies, so keep the clock going.
        // Set in a callback, which TypeScript doesn't follow.
        let finished = false as boolean;
        void running.then(() => (finished = true));
        while (!finished) await vi.advanceTimersByTimeAsync(1);
    });
});

describe("tabs", () => {
    it("are General, Experiments and Log, each with Close", async () => {
        await open();
        expect(tabs()).toEqual(["General", "Experiments", "Log"]);
        for (const name of ["General", "Experiments", "Log"]) {
            openTab(name);
            expect(
                screen.getByRole("tab", { name }).getAttribute("aria-selected"),
            ).toBe("true");
            fireEvent.click(screen.getByRole("button", { name: "Close" }));
        }
        expect(closed).toBe(3);
    });

    const rows = () =>
        [...document.querySelectorAll(".buttons")].map((row) =>
            [...row.querySelectorAll("button")].map((b) => b.textContent),
        );

    it("have the link's buttons in General's deck group, and Clear on Log", async () => {
        storage.addNotification("warn", "Hm");
        await open();
        expect(rows()).toEqual([["Set up again", "Unlink…"]]);
        const group = screen.getByRole("group", { name: "Anki deck" });
        expect(group.querySelector(".buttons")).not.toBeNull();
        openTab("Experiments");
        expect(screen.queryByRole("button", { name: "Unlink…" })).toBeNull();
        openTab(/^Log/);
        await button("Clear the Log");
        expect(screen.queryByRole("button", { name: "Unlink…" })).toBeNull();
    });

    it("have the × while setting up again, beside the step's Cancel", async () => {
        await open();
        await click("Set up again");
        await button("Cancel");
        await click("Close");
        expect(closed).toBe(1);
    });

    it("keep each step's Cancel while setting up again", async () => {
        await open();
        const back = async (name: string) => {
            await click(name);
            await button("Set up again");
            await click("Set up again");
        };
        world().permission = "denied";
        await click("Set up again");
        await screen.findByText(/denied this script access/);
        await back("Cancel");
        await screen.findByText(/denied this script access/);
        world().permission = "granted";
        await click("Try again");
        await button("Create");
        fireEvent.click(screen.getByRole("tab", { name: "Link existing" }));
        await button("Check");
        await back("Cancel");
        await button("Create");
        type("Note type name", "Stub 2");
        world().before.createModel = () => {
            throw new Error("name taken");
        };
        await create();
        await screen.findByText(/name taken/);
        await back("Cancel");
        await button("Create");
        await click("Close");
        // The dialog's ×: it closes all of Settings.
        expect(closed).toBe(1);
    });

    it("keep the link's buttons on General", async () => {
        await open();
        openTab("Experiments");
        expect(screen.queryByRole("button", { name: "Unlink…" })).toBeNull();
        expect(
            screen.queryByRole("button", { name: "Set up again" }),
        ).toBeNull();
        openTab("Log");
        await screen.findByText("Nothing logged yet.");
        openTab("General");
        await button("Unlink…");
        await button("Set up again");
    });

    it("keep what Sync now reported while another tab is looked at", async () => {
        setup([{ gp: 1, next: null }]);
        world().reviews.delete(1);
        await open();
        await click("Sync now");
        await screen.findByText(/not found on Bunpro/);
        openTab("Experiments");
        openTab("General");
        expect(screen.getByText(/not found on Bunpro/)).toBeTruthy();
    });

    it("count the unread warnings and errors on Log", async () => {
        storage.addNotification("ok", "Fine");
        storage.addNotification("warn", "Hm");
        storage.addNotification("error", "Oh");
        await open();
        await waitFor(() => {
            expect(tabs()).toEqual(["General", "Experiments", "Log2"]);
        });
        openTab(/^Log/);
        await waitFor(() => {
            expect(tabs()).toEqual(["General", "Experiments", "Log"]);
        });
    });

    it("offer to reset the icon's position, only while it has been moved", async () => {
        const reset = () =>
            screen.getByRole<HTMLButtonElement>("button", {
                name: "Reset position",
            });
        await open();
        expect(reset().disabled).toBe(true);
        expect(description(reset())).toBe(
            "You can drag it anywhere on the page.",
        );
        // Another tab drags it.
        setFromOtherTab("indicatorPosition", {
            corner: "top-left",
            x: 1,
            y: 2,
        });
        await waitFor(() => {
            expect(reset().disabled).toBe(false);
        });
        fireEvent.click(reset());
        expect(storage.indicatorPosition.load()).toBeNull();
        await waitFor(() => {
            expect(reset().disabled).toBe(true);
        });
    });

    it("give way to setting up's own while setting up", async () => {
        await open(null);
        await button("Create");
        expect(tabs()).toEqual(["Create new", "Link existing", "Log"]);
    });

    // The stylesheet gives a dialog with a .tab-body one height, scrolling that part.
    const body = () => document.querySelector(".tab-body");

    it("show each one's content in the body that scrolls, with the buttons outside it", async () => {
        storage.addNotification("warn", "Hm");
        await open();
        const first = body();
        const shown = {
            General: () => screen.getByText("Not synced yet"),
            Experiments: () => screen.getByText(/unfinished wrap-ups$/),
            Log: () => screen.getByText("Hm"),
        };
        for (const [name, content] of Object.entries(shown)) {
            openTab(new RegExp(`^${name}`));
            expect(body()).toBe(first);
            const found = await waitFor(content);
            expect(first?.contains(found)).toBe(true);
            const close = screen.getByRole("button", { name: "Close" });
            expect(close.title).toBe("Close");
            expect(close.closest(".buttons")).toBeNull();
            expect(close.parentElement).toBe(first?.parentElement);
        }
    });

    it("start each one at its top", async () => {
        await open();
        const scrolled = body();
        if (!scrolled) throw new Error("no tab body");
        for (const name of ["Experiments", "Log", "General"]) {
            scrolled.scrollTop = 50;
            openTab(new RegExp(`^${name}`));
            await waitFor(() => expect(scrolled.scrollTop).toBe(0));
        }
    });

    it("leave unlinking at its natural height", async () => {
        await open();
        await click("Unlink…");
        await button("Unlink");
        expect(body()).toBeNull();
    });

    it("of setting up have the same body, each starting at its top", async () => {
        await open(null);
        expect(body()?.textContent).toBe("Checking Anki…");
        const first = body();
        expect(first?.contains(await button("Create"))).toBe(true);
        openTab("Link existing");
        const check = await button("Check");
        expect(body()?.contains(check)).toBe(true);
        // A new box, not the last one still scrolled.
        expect(body()).not.toBe(first);
    });
});

const logged = () => world().notices;
const entry = (text: string) => ({ kind: "ok", text });
const UNLINKED = "Unlinked from Anki deck did:1. Its stubs stay in Anki.";

describe("unlinking", () => {
    const unlink = async () => {
        await click("Unlink…");
        await click("Unlink");
    };

    it("asks first, then unlinks without touching Anki's stubs", async () => {
        setup([
            { gp: 1, next: null },
            { gp: 2, next: null },
        ]);
        await open();
        await click("Unlink…");
        expect(text()).toContain("Unlink deck did:1?");
        expect(text()).toContain("search mid:2 in Anki's Browser");
        await click("Cancel");
        expect(logged()).toEqual([]);
        await unlink();
        await screen.findByRole("tab", { name: "Create new" });
        expect(storage.loadLink()).toBeNull();
        expect(world().stubs.size).toBe(2);
        expect(world().anki).toEqual([]);
        expect(logged()).toEqual([entry(UNLINKED)]);
    });

    it("works with Anki closed", async () => {
        world().ankiDown = true;
        await open();
        await unlink();
        await screen.findByRole("tab", { name: "Create new" });
        expect(storage.loadLink()).toBeNull();
        expect(logged()).toEqual([entry(UNLINKED)]);
    });

    it.each([
        [1, "1 answer waiting for Anki was dropped."],
        [2, "2 answers waiting for Anki were dropped."],
    ])("says how many waiting answers it dropped: %i", async (n, dropped) => {
        for (let at = 1; at <= n; at++)
            await storage.saveAnswer({ reviewId: 10, grade: 3, at });
        await open();
        await unlink();
        await screen.findByRole("tab", { name: "Create new" });
        expect(await storage.loadAnswers()).toEqual([]);
        expect(logged()).toEqual([entry(`${UNLINKED} ${dropped}`)]);
    });

    it("logs once for a double click", async () => {
        await open();
        await click("Unlink…");
        const confirm = await button("Unlink");
        fireEvent.click(confirm);
        fireEvent.click(confirm);
        await screen.findByRole("tab", { name: "Create new" });
        expect(logged()).toEqual([entry(UNLINKED)]);
    });

    it.each([
        ["cleared", ["clear"]],
        ["read or cleared", ["getAll", "clear"]],
    ] as const)(
        "logs it once when the queue can't be %s",
        async (_, broken) => {
            await storage.saveAnswer({ reviewId: 10, grade: 3, at: 1 });
            for (const method of broken)
                vi.spyOn(IDBObjectStore.prototype, method).mockImplementation(
                    () => {
                        throw new Error("full");
                    },
                );
            await open();
            await unlink();
            const failed = await screen.findByText(/Can't store answers.*full/);
            expect(failed).toBeTruthy();
            expect(storage.loadLink()).toBeNull();
            // Still waiting, so not said to be dropped.
            expect(logged()).toEqual([entry(UNLINKED)]);
            await click("Unlink");
            await screen.findByText(/Can't store answers.*full/);
            expect(logged()).toEqual([entry(UNLINKED)]);
        },
    );
});

describe("linking, in the Log", () => {
    it("says which deck, and which one it replaced", async () => {
        await open(null);
        await button("Create");
        type("Note type name", "Stub 2");
        await create();
        await seeDeck(1);
        expect(logged()).toEqual([entry("Linked to Anki deck did:1.")]);

        await click("Set up again");
        await button("Create");
        type("Deck name", "Other");
        type("Note type name", "Stub 3");
        await create();
        await seeDeck(10);
        expect(logged().slice(1)).toEqual([
            entry("Linked to Anki deck did:10 instead of did:1."),
        ]);
    });

    it("says it's the same deck again", async () => {
        setup([{ gp: 1, next: null }]);
        await open();
        await click("Set up again");
        openTab("Link existing");
        await click("Check");
        await click("Link");
        await seeDeck(1);
        expect(logged()).toEqual([entry("Linked to Anki deck did:1 again.")]);
    });

    it("leaves out adding the account to an old link", async () => {
        storage.saveLink({ ...LINK, bunproUserId: undefined }, { quiet: true });
        const { accountMismatch } = await import("@/bunpro/account");
        const old = storage.loadLink();
        if (!old) throw new Error("not linked");
        expect(await accountMismatch(old)).toBeNull();
        expect(storage.loadLink()?.bunproUserId).toBe(1);
        expect(logged()).toEqual([]);
    });
});
