/** src/bunpro: Bunpro's API, account, items, reviews, decks and settings. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetWorld, setup, world, type BunproItem } from "./fakes/world";

const NOW = new Date(2026, 11, 13, 10, 0).getTime();
const COOKIE = "frontend_api_token=test";

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    resetWorld();
    vi.resetModules();
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    Object.assign(document, { cookie: COOKIE });
});

const api = () => import("@/bunpro/api");
const items = () => import("@/bunpro/items");
const gp = (id: number): BunproItem => ({
    type: "GrammarPoint",
    id,
    title: `gp${id}`,
    slug: `gp-${id}`,
});

describe("the API", () => {
    it("sends the token from Bunpro's cookie", async () => {
        Object.assign(document, {
            cookie: `theme=dark; frontend_api_token=${encodeURIComponent(" a b ")}`,
        });
        const { signedIn, bunproRequest } = await api();
        expect(signedIn()).toBe(true);
        await expect(bunproRequest("GET", "/user")).resolves.toMatchObject({
            user: { data: { attributes: { id: 1 } } },
        });
    });

    it("says when there's no token", async () => {
        Object.assign(document, { cookie: "theme=dark; frontend_api_token=" });
        const { signedIn, bunproRequest } = await api();
        expect(signedIn()).toBe(false);
        await expect(bunproRequest("GET", "/user")).rejects.toThrow(
            "Not signed in to Bunpro.",
        );
        Object.assign(document, { cookie: "" });
        expect(signedIn()).toBe(false);
    });

    it("says when Bunpro has signed the user out", async () => {
        world().failPaths.set("/user", 401);
        const { bunproRequest } = await api();
        await expect(bunproRequest("GET", "/user")).rejects.toThrow(
            "Bunpro says you're signed out.",
        );
    });

    it("reports any other failure with its status", async () => {
        world().failPaths.set("/user", 503);
        const { bunproRequest } = await api();
        await expect(bunproRequest("GET", "/user")).rejects.toThrow(
            "Bunpro /user responded 503",
        );
    });
});

describe("the account", () => {
    /** A link from before accounts were kept. */
    const OLD_LINK = {
        deckId: 1,
        deckName: "Bunpro",
        noteTypeId: 2,
        noteTypeName: "Bunpro stub",
        linkedAt: "2026-12-01T00:00:00.000Z",
    };
    const account = () => import("@/bunpro/account");

    it("trusts the link when Bunpro can't say who's signed in", async () => {
        world().failPaths.set("/user", 500);
        const { accountMismatch } = await account();
        expect(
            await accountMismatch({ ...OLD_LINK, bunproUserId: 2 }),
        ).toBeNull();
    });

    it("adopts the signed-in account for a link from before accounts were kept", async () => {
        const storage = await import("@/storage");
        storage.saveLink(OLD_LINK, { quiet: true });
        const { accountMismatch } = await account();
        expect(await accountMismatch(OLD_LINK)).toBeNull();
        expect(storage.loadLink()).toEqual({
            ...OLD_LINK,
            bunproUserId: 1,
            bunproUsername: "user1",
        });
    });

    it("names another account by its name, or says so without one", async () => {
        world().userId = 2;
        const { accountMismatch } = await account();
        const link = { ...OLD_LINK, bunproUserId: 1 };
        expect(
            await accountMismatch({ ...link, bunproUsername: "user1" }),
        ).toBe(
            "You're signed in to Bunpro as user2, but the Anki deck is linked to user1. The bridge is paused until you sign in as user1 or set it up again in Settings.",
        );
        expect(await accountMismatch(link)).toContain(
            "linked to another account. The bridge is paused until you sign in as another account",
        );
    });
});

describe("the SRS interval modifiers", () => {
    const modifier = async (type: "GrammarPoint" | "Vocab") =>
        (await import("@/bunpro/account")).intervalModifier(type);

    it("reads each type's modifier from the account", async () => {
        world().modifiers = { grammar: 0.8, vocab: 1.5 };
        expect(await modifier("GrammarPoint")).toBe(0.8);
        expect(await modifier("Vocab")).toBe(1.5);
    });

    it("takes Bunpro's default for a missing or unusable one", async () => {
        world().modifiers = { vocab: 0 };
        expect(await modifier("GrammarPoint")).toBe(1);
        expect(await modifier("Vocab")).toBe(1);
    });

    it("takes the default when Bunpro can't be asked, and asks again next time", async () => {
        world().modifiers = { grammar: 2 };
        world().failPaths.set("/user", 500);
        expect(await modifier("GrammarPoint")).toBe(1);
        world().failPaths.clear();
        expect(await modifier("GrammarPoint")).toBe(2);
    });

    it("asks again after an hour, so a long-open tab sees a change", async () => {
        world().modifiers = { grammar: 2 };
        expect(await modifier("GrammarPoint")).toBe(2);
        world().modifiers = { grammar: 3 };
        vi.setSystemTime(Date.now() + 59 * 60 * 1000);
        expect(await modifier("GrammarPoint")).toBe(2);
        vi.setSystemTime(Date.now() + 60 * 1000);
        expect(await modifier("GrammarPoint")).toBe(3);
    });
});

describe("items", () => {
    it("reads an item page's path", async () => {
        const { parseItemPath } = await items();
        expect(parseItemPath("/grammar_points/%E3%81%A6%E3%82%82?x=1")).toEqual(
            {
                type: "GrammarPoint",
                slug: "ても",
            },
        );
        expect(parseItemPath("/vocabs/銀行")).toEqual({
            type: "Vocab",
            slug: "銀行",
        });
        expect(parseItemPath("/grammar_points/")).toBeNull();
        expect(parseItemPath("/dashboard")).toBeNull();
    });

    it("fetches an item by its slug", async () => {
        world().items.push({
            type: "Vocab",
            id: 1030,
            title: "銀行",
            slug: "銀行",
        });
        const { fetchItem, itemLink } = await items();
        const item = await fetchItem("Vocab", "銀行");
        expect(item).toEqual({
            type: "Vocab",
            id: 1030,
            title: "銀行",
            slug: "銀行",
        });
        expect(itemLink(item)).toBe(
            "https://bunpro.jp/vocabs/%E9%8A%80%E8%A1%8C",
        );
    });

    it("refuses an item reply it can't read", async () => {
        world().items.push({ ...gp(5), title: 5 as unknown as string });
        const { fetchItem } = await items();
        await expect(fetchItem("GrammarPoint", "gp-5")).rejects.toThrow(
            "Bunpro's item data has an unexpected format.",
        );
    });
});

describe("reviews", () => {
    const record = (attributes: Record<string, unknown>, id = "77") => ({
        id,
        attributes: {
            reviewable_type: "GrammarPoint",
            reviewable_id: 7,
            streak: 3,
            next_review: null,
            ...attributes,
        },
    });

    it("reads a review, with Bunpro's defaults for missing counts", async () => {
        world().hydrateExtra.push(record({ is_recurring_mastered: true }));
        const { fetchReviewsFor } = await items();
        expect(
            await fetchReviewsFor([{ type: "GrammarPoint", id: 7 }]),
        ).toEqual([
            {
                id: 77,
                item: { type: "GrammarPoint", id: 7 },
                streak: 3,
                nextReview: null,
                timesStudied: 0,
                accuracy: 100,
                recurringMastered: true,
                updatedAt: null,
                startedAt: null,
                pendingMisses: 0,
            },
        ]);
    });

    it("reads the misses Bunpro hasn't closed with a wrap-up", async () => {
        world().hydrateExtra.push(record({ review_misses: 2 }));
        const { fetchReviewsFor } = await items();
        const [review] = await fetchReviewsFor([
            { type: "GrammarPoint", id: 7 },
        ]);
        expect(review?.pendingMisses).toBe(2);
    });

    it("skips other types, items not asked for, and removed reviews", async () => {
        world().hydrateExtra.push(
            record({ reviewable_type: "Kanji" }),
            record({ reviewable_id: 8 }),
            record({ complete: false }),
        );
        const { fetchReviewsFor } = await items();
        expect(
            await fetchReviewsFor([{ type: "GrammarPoint", id: 7 }]),
        ).toEqual([]);
    });

    it("asks in batches", async () => {
        setup(
            Array.from({ length: 120 }, (_, i) => ({ gp: i + 1, next: null })),
        );
        const { fetchReviewsFor } = await items();
        const found = await fetchReviewsFor(
            Array.from({ length: 120 }, (_, i) => ({
                type: "GrammarPoint" as const,
                id: i + 1,
            })),
        );
        expect(found).toHaveLength(120);
    });

    it("refuses a reply it can't read", async () => {
        world().hydrateReply = { data: "nothing" };
        const { fetchReviewsFor } = await items();
        await expect(
            fetchReviewsFor([{ type: "GrammarPoint", id: 7 }]),
        ).rejects.toThrow("Bunpro's review data has an unexpected format.");
    });
});

describe("decks", () => {
    const decks = () => import("@/bunpro/decks");

    it("reads a deck's title", async () => {
        world().bunproDecks["N5"] = { title: "JLPT N5", units: [] };
        const { fetchDeck } = await decks();
        expect(await fetchDeck("N5")).toEqual({ code: "N5", title: "JLPT N5" });
    });

    it("refuses deck info it can't read", async () => {
        world().bunproDecks["N5"] = {
            title: 5 as unknown as string,
            units: [],
        };
        const { fetchDeck } = await decks();
        await expect(fetchDeck("N5")).rejects.toThrow(
            "Bunpro's deck data has an unexpected format.",
        );
    });

    it("lists every reviewable item, unit by unit and page by page", async () => {
        const many = Array.from({ length: 1001 }, (_, i) => gp(100 + i));
        world().bunproDecks["N5"] = {
            title: "JLPT N5",
            units: [
                { id: 1, items: [gp(1), { ...gp(2), type: "Kanji" }, gp(3)] },
                { id: "2", items: [] },
                { id: 3, items: many },
            ],
        };
        const progress: [number, number][] = [];
        const { fetchDeckItems } = await decks();
        const found = await fetchDeckItems("N5", (done, units) =>
            progress.push([done, units]),
        );
        expect(found.slice(0, 2)).toEqual([gp(1), gp(3)]);
        expect(found).toHaveLength(2 + 1001);
        expect(progress).toEqual([
            [0, 2],
            [1, 2],
            [2, 2],
        ]);
    });

    it("warns when it reads fewer items than Bunpro counts", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        world().bunproDecks["N5"] = {
            title: "JLPT N5",
            units: [{ id: 1, items: [gp(1), gp(2)] }],
            undetailed: [2],
            unpaged: true, // a reply without a page count is one page
        };
        const { fetchDeckItems } = await decks();
        expect(await fetchDeckItems("N5")).toEqual([gp(1)]);
        expect(warn).toHaveBeenCalledWith(
            "[bunpro-fsrs] deck N5: read 1 items, Bunpro counts 2",
        );
    });

    it("refuses unit counts or contents it can't read", async () => {
        world().bunproDecks["N5"] = {
            title: "JLPT N5",
            units: [{ id: 1, items: [gp(1)] }],
            total: "lots" as unknown as number,
        };
        const { fetchDeckItems } = await decks();
        await expect(fetchDeckItems("N5")).rejects.toThrow(
            "Bunpro's deck unit list has an unexpected format.",
        );

        world().bunproDecks["N5"] = {
            title: "JLPT N5",
            units: [
                { id: 1, items: [{ ...gp(1), slug: 1 as unknown as string }] },
            ],
        };
        await expect(fetchDeckItems("N5")).rejects.toThrow(
            "Bunpro's deck contents have an unexpected format.",
        );
    });
});

describe("Master+", () => {
    const settings = () => import("@/bunpro/settings");

    it("finds the switches wherever the reply nests them", async () => {
        world().settingsReply = {
            meta: null,
            user: [
                { x: 1 },
                { prefs: { allow_recurring_mastered_vocab: true } },
            ],
        };
        const { masterPlusWarning } = await settings();
        expect(await masterPlusWarning()).toBe(
            "Master+ is on for vocab. A bridged item whose Anki interval is past 176 days is at Master on Bunpro, and Master+ may bring it back early; the script tells you if it does.",
        );
    });

    it("says nothing when it's off, missing or unreadable", async () => {
        const { masterPlusWarning } = await settings();
        expect(await masterPlusWarning()).toBeNull();
        world().settingsReply = { user: { theme: "dark" } };
        expect(await masterPlusWarning()).toBeNull();
        world().settingsReply = { allow_recurring_mastered_vocab: "yes" };
        expect(await masterPlusWarning()).toBeNull();
    });
});

describe("stages", () => {
    it("gives the lowest stage whose interval reaches an Anki interval", async () => {
        const { stageForInterval } = await import("@/bunpro/stages");
        // An Anki review interval is at least 1 d, but 0 and fractions give
        // a sensible stage too.
        expect(
            [0, 0.1, 0.5, 1, 3, 30, 100, 176, 177, 400, 730, 1000].map((d) =>
                stageForInterval(d, 1),
            ),
        ).toEqual([1, 1, 3, 3, 5, 9, 11, 11, 12, 12, 12, 12]);
        // Exactly a stage's interval counts; a day over doesn't.
        expect(stageForInterval(48, 1)).toBe(9);
        expect(stageForInterval(49, 1)).toBe(10);
        // Times the SRS interval modifier: stage 9 is 38.4 d at x0.8.
        expect(stageForInterval(38, 0.8)).toBe(9);
        expect(stageForInterval(39, 0.8)).toBe(10);
    });

    it("gives a stage's interval in whole days, at least 1", async () => {
        const { stageDays } = await import("@/bunpro/stages");
        expect([0, 1, 3, 5, 11, 12].map((stage) => stageDays(stage))).toEqual([
            1, 1, 1, 4, 176, 730,
        ]);
        // Times the SRS interval modifier.
        expect(stageDays(5, 2)).toBe(8);
        expect(stageDays(11, 0.5)).toBe(88);
        // Rounded down, so stageForInterval gives the stage back: 4 d x0.9 is 3.6 d.
        expect(stageDays(5, 0.9)).toBe(3);
        expect(stageDays(4, 1.25)).toBe(2);
        expect(stageDays(1, 0.5)).toBe(1);
        expect(stageDays(-1)).toBe(1);
        expect(stageDays(99)).toBe(730);
        expect(stageDays(NaN)).toBe(1);
    });
});
