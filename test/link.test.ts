/** Link existing: checking a deck of stubs, then linking it. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
    STUB_TYPE_FIELDS,
    resetWorld,
    review,
    setup,
    stub,
    world,
} from "./fakes/world";

let l: typeof import("@/anki/link");
const NOW = new Date(2026, 11, 13, 10, 0).getTime();
const DECK = { name: "Bunpro", id: 1 };

beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    resetWorld();
    vi.resetModules();
    l = await import("@/anki/link");
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

const stubs = (...gps: number[]) =>
    setup(gps.map((gp) => ({ gp, next: NOW + 86400e3 })));

describe("checking a deck", () => {
    it("links a deck of stubs that all match this account's reviews", async () => {
        stubs(1, 2, 3);
        const check = await l.checkDeck(DECK);
        expect(check).toEqual({
            deck: DECK,
            noteType: { name: "Bunpro stub", id: 2 },
            stubCount: 3,
            problems: [],
            warnings: [],
            found: 3,
            renewed: 0,
            missing: [],
        });
    });

    it("ignores a note deleted since it was found", async () => {
        stubs(1, 2);
        world().before.notesInfo = () => {
            world().stubs.delete(100);
        };
        const check = await l.checkDeck(DECK);
        expect(check).toMatchObject({ stubCount: 1, found: 1, problems: [] });
    });

    it("refuses stubs of several note types", async () => {
        stubs(1, 2);
        world().noteTypes["Bunpro stub 2"] = {
            id: 4,
            fields: STUB_TYPE_FIELDS,
        };
        stub(2).model = "Bunpro stub 2";
        const check = await l.checkDeck(DECK);
        expect(check.problems).toEqual([
            'Deck "Bunpro" has stubs of 2 note types (Bunpro stub, Bunpro stub 2). Move or convert them so only one is left.',
        ]);
    });

    it("refuses a stub note type that's gone by the time it's looked up", async () => {
        stubs(1);
        world().before.modelNamesAndIds = () => ({ Basic: 3 });
        const check = await l.checkDeck(DECK);
        expect(check.noteType).toBeNull();
        expect(check.problems).toEqual([
            `Note type "Bunpro stub" isn't in Anki any more. Check again.`,
        ]);
    });

    it("uses the collection's one stub note type for a deck with no stubs", async () => {
        const check = await l.checkDeck(DECK);
        expect(check.noteType).toEqual({ name: "Bunpro stub", id: 2 });
        expect(check.stubCount).toBe(0);
        expect(check.problems).toEqual([]);
        expect(check.warnings).toEqual([
            'Deck "Bunpro" has no stubs yet: it will use note type "Bunpro stub". Bridge items from their pages or decks.',
        ]);
    });

    it("refuses a deck with no stubs when no note type has the stub fields", async () => {
        delete world().noteTypes["Bunpro stub"];
        const check = await l.checkDeck(DECK);
        expect(check.problems).toEqual([
            'Deck "Bunpro" has no stub notes, and no note type has the stub fields (ReviewId, ReviewableType, ReviewableId, Name, Link, BridgeState). If this deck was made before 1.0, see Upgrading in the README; otherwise use "Create new".',
        ]);
    });

    it("doesn't take a note type with only some stub fields for a stub type", async () => {
        world().noteTypes["Half a stub"] = {
            id: 5,
            fields: ["ReviewId", "Name"],
        };
        const check = await l.checkDeck(DECK);
        expect(check.noteType).toEqual({ name: "Bunpro stub", id: 2 });
        expect(check.problems).toEqual([]);
    });

    it("skips a note type whose fields Anki can't list", async () => {
        // The first one asked: Basic.
        world().before.modelFieldNames = () => {
            throw new Error("model was not found");
        };
        const check = await l.checkDeck(DECK);
        expect(check.noteType).toEqual({ name: "Bunpro stub", id: 2 });
    });

    it("refuses a deck with no stubs when several note types have the stub fields", async () => {
        world().noteTypes["Bunpro stub 2"] = {
            id: 4,
            fields: STUB_TYPE_FIELDS,
        };
        const check = await l.checkDeck(DECK);
        expect(check.problems).toEqual([
            'Deck "Bunpro" has no stub notes, and several note types have the stub fields (Bunpro stub, Bunpro stub 2). Add a stub of the right one to the deck, or use "Create new".',
        ]);
    });

    it("warns about other notes in the deck", async () => {
        stubs(1);
        world().otherNotes.push(
            { note: 7, deck: 1, model: "Basic" },
            { note: 8, deck: 9, model: "Basic" }, // another deck
        );
        const check = await l.checkDeck(DECK);
        expect(check.stubCount).toBe(1);
        expect(check.warnings).toEqual([
            "The deck also has 1 other note. The bridge ignores them, but they use the same preset as the stubs.",
        ]);
    });

    it("links without the Master+ note when Bunpro's settings can't be read", async () => {
        stubs(1);
        world().masterPlus = { grammar: true, vocab: false };
        world().failPaths.set("/user/advanced_settings", 500);
        const check = await l.checkDeck(DECK);
        expect(check.problems).toEqual([]);
        expect(check.warnings).toEqual([]);
    });

    it("warns about Master+", async () => {
        stubs(1);
        world().masterPlus = { grammar: true, vocab: true };
        const check = await l.checkDeck(DECK);
        expect(check.warnings).toEqual([
            "Master+ is on for grammar and vocab. A bridged item whose Anki interval is past 176 days is at Master on Bunpro, and Master+ brings it back about 8 months after it gets there; if Anki doesn't want it yet, the script sets it to Master again.",
        ]);
    });
});

describe("the account check", () => {
    it("counts stubs whose item has a new review as renewed", async () => {
        stubs(1, 2);
        review(2).id = 999;
        const check = await l.checkDeck(DECK);
        expect(check).toMatchObject({ found: 1, renewed: 1, missing: [] });
        expect(check.warnings).toEqual([]);
    });

    it("lists stubs with no review in this account", async () => {
        stubs(1, 2, 3);
        world().reviews.delete(2);
        world().reviews.delete(3);
        stub(3).name = ""; // listed by its note ID
        const check = await l.checkDeck(DECK);
        expect(check.found).toBe(1);
        expect(check.missing).toEqual([
            { noteId: 201, name: "gp2" },
            { noteId: 301, name: "note 301" },
        ]);
        expect(check.warnings).toEqual([
            "2 stubs have no review in this account (removed from reviews on Bunpro?). They stay in Anki but won't be bridged.",
        ]);
    });

    it("doesn't count a stub whose ReviewId is another item's review as found", async () => {
        stubs(1, 2);
        stub(2).reviewId = 10; // gp1's review
        const check = await l.checkDeck(DECK);
        expect(check).toMatchObject({ found: 1, renewed: 1 });
    });

    it("doesn't take stubs that all have new reviews for another account's", async () => {
        stubs(1);
        review(1).id = 999;
        const check = await l.checkDeck(DECK);
        expect(check).toMatchObject({ found: 0, renewed: 1, missing: [] });
        expect(check.warnings).toEqual([]);
    });

    it("lists a stub that names no Bunpro item (edited by hand?)", async () => {
        stubs(1, 2);
        stub(2).type = "Grammar";
        const check = await l.checkDeck(DECK);
        expect(check.found).toBe(1);
        expect(check.missing).toEqual([{ noteId: 201, name: "gp2" }]);
    });

    it("says so when one stub has no review", async () => {
        stubs(1, 2);
        world().reviews.delete(2);
        const check = await l.checkDeck(DECK);
        expect(check.warnings).toEqual([
            "1 stub has no review in this account (removed from reviews on Bunpro?). They stay in Anki but won't be bridged.",
        ]);
    });

    it("warns when no stub matches: made on another account", async () => {
        stubs(1, 2);
        world().reviews.clear();
        const check = await l.checkDeck(DECK);
        expect(check.found).toBe(0);
        expect(check.missing).toHaveLength(2);
        expect(check.warnings).toEqual([
            "None of the stubs match a review in the Bunpro account you're signed in to. They were probably made on another account.",
        ]);
    });
});

describe("access", () => {
    it("lists the decks in Anki's order", async () => {
        expect(await l.listDecks()).toEqual([
            { name: "Default", id: 9 },
            { name: "Bunpro", id: 1 },
        ]);
    });

    it("stops when AnkiConnect denies access", async () => {
        world().permission = "denied";
        await expect(l.checkDeck(DECK)).rejects.toThrow(
            "AnkiConnect denied this script access.",
        );
    });

    it("stops when AnkiConnect wants an API key", async () => {
        world().requireApikey = true;
        await expect(l.listDecks()).rejects.toThrow("require an API key");
    });

    it("stops when FSRS is off", async () => {
        world().fsrs = false;
        await expect(l.listDecks()).rejects.toThrow("FSRS is off.");
    });
});

describe("linking", () => {
    it("stores the deck, note type and signed-in account", async () => {
        stubs(1);
        const linked = await l.link(await l.checkDeck(DECK));
        expect(linked).toEqual({
            deckId: 1,
            deckName: "Bunpro",
            noteTypeId: 2,
            noteTypeName: "Bunpro stub",
            linkedAt: new Date(NOW).toISOString(),
            bunproUserId: 1,
            bunproUsername: "user1",
        });
    });

    it("links without the account when Bunpro can't say who's signed in", async () => {
        stubs(1);
        const check = await l.checkDeck(DECK);
        world().failPaths.set("/user", 500);
        const linked = await l.link(check);
        expect(linked).not.toHaveProperty("bunproUserId");
        expect(linked.deckId).toBe(1);
    });

    it("refuses a check with problems, or without a note type", async () => {
        stubs(1);
        const check = await l.checkDeck(DECK);
        await expect(l.link({ ...check, problems: ["x"] })).rejects.toThrow(
            "This deck can't be linked.",
        );
        await expect(l.link({ ...check, noteType: null })).rejects.toThrow(
            "This deck can't be linked.",
        );
    });

    it("refuses a deck with problems", async () => {
        world().noteTypes = {};
        const check = await l.checkDeck(DECK);
        await expect(l.link(check)).rejects.toThrow(
            "This deck can't be linked.",
        );
    });
});
