// @vitest-environment happy-dom
/** Settings → Log: searching it, Show more, Clear and Export. */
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
import { resetWorld, world } from "./fakes/world";

vi.mock("@/bridge/recover", () => ({
    recover: vi.fn(() => Promise.resolve()),
}));

const NOW = new Date(2026, 11, 13, 10, 0).getTime();

let storage: typeof import("@/storage");

// The first load of everything it imports, in a busy run, is slow.
beforeAll(async () => {
    await import("@/ui/Notifications");
}, 60_000);

beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    resetWorld();
    vi.resetModules();
    storage = await import("@/storage");
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
});

interface Stored {
    id: number;
    at: number;
    kind: "ok" | "warn" | "error";
    text: string;
}

const entry = (id: number, text = `n${id}`): Stored => ({
    id,
    at: NOW,
    kind: "ok",
    text,
});
const entries = (count: number, from = 1) =>
    Array.from({ length: count }, (_, i) => entry(from + i));

/** Stored before the Log is first opened: the new database takes them over. */
const seed = (stored: object[]) => world().gm.set("notifications", stored);

/** Writes straight into the Log's database, telling no one. */
async function put(value: object) {
    await storage.unreadCounts();
    const db = await new Promise<IDBDatabase>((done) => {
        const request = indexedDB.open("bunpro-fsrs-log");
        request.onsuccess = () => done(request.result);
    });
    const transaction = db.transaction("entries", "readwrite");
    transaction.objectStore("entries").put(value);
    await new Promise((done) => (transaction.oncomplete = done));
    db.close();
}

async function open() {
    const { Notifications } = await import("@/ui/Notifications");
    return render(h(Notifications, {}));
}

const rows = () =>
    [...document.querySelectorAll(".notifications .text")].map(
        (text) => text.textContent,
    );
const see = (expected: unknown[]) =>
    waitFor(() => expect(rows()).toEqual(expected));
const count = (length: number) =>
    waitFor(() => expect(rows()).toHaveLength(length));
const says = (text: string) => screen.findByText(text);
const button = (name: string) => screen.queryByRole("button", { name });
const click = async (name: string) => {
    fireEvent.click(await screen.findByRole("button", { name }));
};
const field = () =>
    screen.getByRole<HTMLInputElement>("searchbox", { name: "Search the Log" });
const type = (value: string) => fireEvent.input(field(), { target: { value } });
const settle = async () => {
    // The Log's IndexedDB takes a task per step.
    for (let i = 0; i < 30; i++)
        await new Promise((done) => setImmediate(done));
};

describe("Show more", () => {
    it("isn't there, nor the toolbar, for an empty Log", async () => {
        await open();
        await says("Nothing logged yet.");
        expect(screen.queryByRole("searchbox")).toBeNull();
        expect(screen.queryByRole("button")).toBeNull();
    });

    it.each([1, 100])("isn't there for %i entries", async (n) => {
        seed(entries(n));
        await open();
        await count(n);
        expect(button("Show more")).toBeNull();
    });

    it.each([
        [101, [101]],
        [250, [200, 250]],
    ])("adds 100 each time, of %i entries", async (n, after) => {
        seed(entries(n));
        await open();
        await count(100);
        expect(rows()[0]).toBe(`n${n}`);
        const first = document.querySelector(".notifications li");
        for (const shown of after) {
            await click("Show more");
            await count(shown);
        }
        expect(rows().at(-1)).toBe("n1");
        expect(button("Show more")).toBeNull();
        // The same rows, so the browser keeps the scroll position.
        expect(document.querySelector(".notifications li")).toBe(first);
    });

    it("keeps the number shown when entries arrive, until the query changes", async () => {
        seed(entries(250));
        await open();
        await click("Show more");
        await count(200);
        storage.addNotification("ok", "new");
        await waitFor(() => expect(rows()[0]).toBe("new"));
        expect(rows()).toHaveLength(200);
        type("n");
        await count(100);
    });
});

describe("searching", () => {
    it("finds matches older than a batch of reads, across gaps in the ids", async () => {
        // High ids, as after a Clear; every third one dropped.
        const ids = entries(1800, 5000).filter((e) => e.id % 3 !== 0);
        seed([entry(4000, "oldest needle"), ...ids, entry(9000, "a needle")]);
        await open();
        await count(100);
        type("needle");
        await see(["a needle", "oldest needle"]);
        expect(button("Show more")).toBeNull();
    });

    it("counts only matches, and offers more of them", async () => {
        seed(entries(300).map((e) => (e.id % 2 ? e : { ...e, text: "even" })));
        await open();
        await count(100);
        type("even");
        await waitFor(() => expect(rows()[99]).toBe("even"));
        await click("Show more");
        await count(150);
        expect(button("Show more")).toBeNull();
    });

    const texts = [
        "銀行: stage 1 → 2 (parked).",
        "Gp2: Good sent to Anki",
        "other",
    ];

    it.each([
        ["SENT good", [1]],
        ["銀行", [0]],
        ["　銀行　parked　", [0]],
        ["   ", [2, 1, 0]],
        ["→", [0]],
        ["(", [0]],
        [".", [0]],
        ["銀行 sent", []],
    ])("matches every word of %j", async (query, found) => {
        seed(texts.map((text, i) => entry(i + 1, text)));
        await open();
        await count(3);
        // From another query, so a blank one is read anew.
        type("nothing");
        await says("No entries match.");
        type(query);
        await see(found.map((i) => texts[i]));
        expect(screen.queryByText("No entries match.") === null).toBe(
            found.length > 0,
        );
    });

    it("shows what arrives only if it matches, and leaves it unread", async () => {
        seed([entry(1, "bank")]);
        await open();
        await see(["bank"]);
        type("bank");
        storage.addNotification("warn", "rain");
        storage.addNotification("warn", "bank holiday");
        await see(["bank holiday", "bank"]);
        expect(await storage.unreadCounts()).toEqual({
            errors: 0,
            warnings: 2,
        });
        type("");
        await see(["bank holiday", "rain", "bank"]);
        expect(await storage.unreadCounts()).toEqual({
            errors: 0,
            warnings: 0,
        });
    });

    it("ends up with the last query's result, whatever was still being read", async () => {
        const hidden = vi
            .spyOn(document, "visibilityState", "get")
            .mockReturnValue("hidden");
        seed([entry(1, "abc"), entry(2, "ab")]);
        await open();
        await count(2);
        storage.addNotification("warn", "a");
        await count(3);
        hidden.mockReturnValue("visible");
        // A read without a query starts, and is overtaken by typing.
        document.dispatchEvent(new Event("visibilitychange"));
        type("a");
        type("ab");
        type("abc");
        await see(["abc"]);
        await settle();
        expect(rows()).toEqual(["abc"]);
        // The overtaken read didn't count as seen.
        expect(await storage.unreadCounts()).toEqual({
            errors: 0,
            warnings: 1,
        });
    });

    it("keeps Recover working", async () => {
        const recover = {
            kind: "wrapup",
            reviewId: 10,
            item: { type: "Vocab", id: 1 },
            name: "銀行",
            counts: { studied: 10, misses: 1 },
        };
        seed([{ ...entry(1, "ignored"), recover }, entry(2, "other")]);
        const { recover: run } = await import("@/bridge/recover");
        await open();
        await count(2);
        type("ignored");
        await see(["ignored"]);
        await click("Recover");
        expect(run).toHaveBeenCalledWith(1);
    });

    it("neither shows nor counts an entry it can't read", async () => {
        seed(entries(102).filter((e) => e.id !== 50));
        await put({ id: 50, kind: "loud" });
        await open();
        await count(100);
        await click("Show more");
        await count(101);
        expect(button("Show more")).toBeNull();
    });

    it("neither shows nor counts a match it can't read", async () => {
        seed(entries(101).filter((e) => e.id !== 50));
        await put({ id: 50, kind: "loud", text: "n50" });
        await open();
        await count(100);
        type("n");
        await count(100);
        await waitFor(() => expect(button("Show more")).toBeNull());
    });
});

describe("Clear", () => {
    const ASK = "Delete every entry? This can't be undone.";
    const clear = () => click("Clear the Log");

    it("asks first, with the focus on Cancel, then back on Clear", async () => {
        seed(entries(2));
        await open();
        await count(2);
        expect(document.activeElement).toBe(document.body);
        await clear();
        const question = await says(ASK);
        expect(screen.queryByRole("searchbox")).toBeNull();
        // Where the trash icon was, so a double click there deletes nothing.
        const row = question.parentElement?.querySelectorAll("button") ?? [];
        expect([...row].map((b) => b.textContent)).toEqual([
            "Delete",
            "Cancel",
        ]);
        await waitFor(() =>
            expect(document.activeElement).toBe(button("Cancel")),
        );
        await click("Cancel");
        await waitFor(() =>
            expect(document.activeElement).toBe(button("Clear the Log")),
        );
        await count(2);
        expect(screen.queryByText(ASK)).toBeNull();
    });

    it("empties the Log and the search on Delete", async () => {
        seed(entries(2));
        await open();
        await count(2);
        type("n1");
        await see(["n1"]);
        await clear();
        await click("Delete");
        await says("Nothing logged yet.");
        storage.addNotification("ok", "later");
        await see(["later"]);
        expect(field().value).toBe("");
    });

    it("drops the question when another tab clears meanwhile", async () => {
        seed(entries(2));
        await open();
        await count(2);
        await clear();
        await storage.clearNotifications();
        setFromOtherTab("logChanged", 1);
        await says("Nothing logged yet.");
        storage.addNotification("ok", "later");
        await see(["later"]);
        expect(screen.queryByText(ASK)).toBeNull();
    });
});

describe("Export", () => {
    /** What was saved: each file's name, content and whether it was in the page. */
    function watchDownloads() {
        const blobs: Blob[] = [];
        const saved: { name: string; url: string; attached: boolean }[] = [];
        const revoked: string[] = [];
        vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
            blobs.push(blob as Blob);
            return `blob:${blobs.length}`;
        });
        vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => {
            revoked.push(url);
        });
        vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
            function (this: HTMLAnchorElement) {
                saved.push({
                    name: this.download,
                    url: this.href,
                    attached: this.isConnected,
                });
            },
        );
        return { blobs, saved, revoked };
    }
    const exportLog = () => click("Export the Log");

    it("saves every entry, oldest first, whatever is searched for", async () => {
        const { blobs, saved } = watchDownloads();
        const card = {
            cardId: 7,
            type: "review",
            queue: 2,
            interval: 3,
            ease: 2500,
            reps: 4,
            lapses: 0,
            due: NOW,
            memory: { stability: 3, difficulty: 5 },
        };
        const review = {
            id: 10,
            item: { type: "Vocab", id: 1 },
            streak: 5,
            nextReview: null,
            timesStudied: 11,
            accuracy: 90,
            recurringMastered: false,
            updatedAt: NOW,
            startedAt: null,
        };
        const stats = {
            item: review.item,
            reviewId: 10,
            review: { before: review },
            card: { before: card },
        };
        seed([
            entry(1, "old, without statistics"),
            { ...entry(2, "銀行"), stats: [stats] },
            {
                ...entry(3, "a deck's"),
                stats: [stats, { ...stats, reviewId: 11 }],
            },
        ]);
        await open();
        await count(3);
        type("銀行");
        await see(["銀行"]);
        await exportLog();
        await waitFor(() => expect(saved).toHaveLength(1));
        const at = new Date(NOW).toISOString();
        const out = {
            item: review.item,
            reviewId: 10,
            review: { before: { ...review, updatedAt: at } },
            card: { before: { ...card, due: at } },
        };
        const line = (id: number, text: string) => ({
            id,
            at,
            kind: "ok",
            text,
        });
        const expected = {
            script: "bunpro-fsrs",
            version: "9.8.7",
            exportedAt: at,
            entries: [
                line(1, "old, without statistics"),
                { ...line(2, "銀行"), stats: [out] },
                {
                    ...line(3, "a deck's"),
                    stats: [out, { ...out, reviewId: 11 }],
                },
            ],
        };
        expect(await blobs[0]?.text()).toBe(JSON.stringify(expected, null, 2));
        expect(blobs[0]?.type).toBe("application/json");
        expect(saved).toEqual([
            {
                name: "bunpro-fsrs-log-2026-12-13.json",
                url: "blob:1",
                attached: false,
            },
        ]);
    });

    it("keeps the file's URL until the next export or the tab closes", async () => {
        const { saved, revoked } = watchDownloads();
        seed(entries(1));
        const tab = await open();
        await exportLog();
        await waitFor(() => expect(saved).toHaveLength(1));
        expect(revoked).toEqual([]);
        await exportLog();
        await waitFor(() => expect(saved).toHaveLength(2));
        expect(revoked).toEqual(["blob:1"]);
        tab.unmount();
        await waitFor(() => expect(revoked).toEqual(["blob:1", "blob:2"]));
    });

    it("saves nothing once the tab is closed", async () => {
        const { blobs } = watchDownloads();
        seed(entries(1));
        const tab = await open();
        await exportLog();
        tab.unmount();
        await settle();
        expect(blobs).toEqual([]);
    });

    it("is disabled while it runs, and says why it failed", async () => {
        const { saved } = watchDownloads();
        seed(entries(1));
        await open();
        await count(1);
        const failing = vi
            .spyOn(IDBObjectStore.prototype, "getAll")
            .mockImplementation(() => {
                throw new Error("full");
            });
        await exportLog();
        const running = button("Export the Log") as HTMLButtonElement;
        await waitFor(() => expect(running.disabled).toBe(true));
        await says("Couldn't export the Log: full");
        expect(running.disabled).toBe(false);
        expect(saved).toEqual([]);
        failing.mockRestore();
        await exportLog();
        await waitFor(() => expect(saved).toHaveLength(1));
        expect(screen.queryByText(/Couldn't export/)).toBeNull();
    });
});

describe("an item's title", () => {
    const grammar = { type: "GrammarPoint", id: 18 } as const;
    const vocab = { type: "Vocab", id: 1030 } as const;
    const about = (item: typeof grammar | typeof vocab) => ({
        item,
        reviewId: item.id,
        review: { before: null },
        card: { before: null },
    });
    const texts = () => import("@/bridge/entries");

    async function show(text: string, stats?: object[]) {
        seed([{ ...entry(1, text), ...(stats ? { stats } : {}) }]);
        await open();
        await see([text]);
        return screen.queryByRole("link");
    }

    it.each([
        [grammar, "～てやる", "https://bunpro.jp/grammar_points/18"],
        [vocab, "銀行", "https://bunpro.jp/vocabs/1030"],
    ])("links to its page (%o)", async (item, title, url) => {
        const { notSyncedEntry } = await texts();
        const link = await show(notSyncedEntry(title, "no card"), [
            about(item),
        ]);
        expect(link?.textContent).toBe(title);
        expect(link?.getAttribute("href")).toBe(url);
        expect(link?.getAttribute("target")).toBe("_blank");
        expect(link?.getAttribute("rel")).toBe("noreferrer");
    });

    it("links in the item's own bridged and unbridged entries", async () => {
        const { bridgedEntry, lessonBridgedEntry, unbridgedEntry } =
            await texts();
        const card = {
            cardId: 1,
            type: "new",
            queue: 0,
            interval: 0,
            ease: 0,
            reps: 0,
            lapses: 0,
            due: null,
            memory: null,
        };
        const all = [
            bridgedEntry("銀行", 3, card, null),
            lessonBridgedEntry("銀行", 1),
            unbridgedEntry("銀行", 3, card, null),
            unbridgedEntry("銀行", null, null, null),
        ];
        seed(
            all.map((text, i) => ({
                ...entry(i + 1, text),
                stats: [about(vocab)],
            })),
        );
        await open();
        await count(all.length);
        expect(
            screen.getAllByRole("link").map((link) => link.textContent),
        ).toEqual(all.map(() => "銀行"));
    });

    it("links up to the first colon of a title that has one", async () => {
        const { notSyncedEntry } = await texts();
        const link = await show(notSyncedEntry("A: B", "no card"), [
            about(vocab),
        ]);
        expect(link?.textContent).toBe("A");
    });

    it.each([
        ["without statistics", undefined],
        ["with none", []],
        ["about several items", [about(grammar), about(vocab)]],
    ])("is plain in an entry %s", async (_, stats) => {
        const { notSyncedEntry } = await texts();
        expect(await show(notSyncedEntry("銀行", "no card"), stats)).toBeNull();
    });

    it.each(["Nothing to change", ": not synced."])(
        "is not made up for %j",
        async (text) => {
            expect(await show(text, [about(vocab)])).toBeNull();
        },
    );

    it.each(["N5", "JLPT: N5"])(
        "isn't linked in the entries of the deck %s",
        async (deck) => {
            const {
                deckBridgedEntry,
                deckStoppedEntry,
                deckUnbridgedEntry,
                notUnbridgedEntry,
            } = await texts();
            const all = [
                deckBridgedEntry(deck, 1, 0),
                deckBridgedEntry(deck, 1, 1),
                deckBridgedEntry(deck, 0, 2),
                deckBridgedEntry(deck, 12, 34),
                deckUnbridgedEntry(deck, 1),
                deckUnbridgedEntry(deck, 12),
                deckStoppedEntry(deck, 1, new Error("Anki is closed.")),
                deckStoppedEntry(deck, 12, new Error("Anki is closed.")),
                notUnbridgedEntry(deck, "Anki is closed."),
            ];
            seed(
                all.map((text, i) => ({
                    ...entry(i + 1, text),
                    stats: [about(vocab)],
                })),
            );
            await open();
            await count(all.length);
            expect(screen.queryByRole("link")).toBeNull();
        },
    );
});
