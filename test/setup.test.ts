/** Setup's "Create new": checking access, the choices, and creating deck, preset and note type. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetWorld, setup, world } from "./fakes/world";

let s: typeof import("@/anki/setup");
const NOW = new Date(2026, 11, 13, 10, 0).getTime();

beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    resetWorld();
    vi.resetModules();
    s = await import("@/anki/setup");
});
afterEach(() => {
    vi.useRealTimers();
});

/** A preset like Default, named and numbered. */
function preset(id: number, name: string, desiredRetention?: number) {
    world().presets.set(id, {
        id,
        name,
        new: { delays: [1, 10], perDay: 20 },
        rev: { perDay: 200 },
        lapse: { delays: [10] },
        ...(desiredRetention === undefined ? {} : { desiredRetention }),
    });
}

describe("checking Anki", () => {
    it("lists decks, note types and the presets decks use, in Anki's order", async () => {
        preset(2, "bunpro 2", 0.85);
        preset(3, "Bunpro");
        preset(4, "Ünused");
        preset(5, "bunpro 10");
        const w = world();
        w.decks = { Default: 1, B: 2, C: 3, D: 4, Filtered: 5 };
        w.deckPresets = { Default: 1, B: 2, C: 3, D: 5 };
        expect(await s.preflight()).toEqual({
            decks: w.decks,
            noteTypes: ["Basic", "Bunpro stub"],
            presets: [
                { id: 3, name: "Bunpro", desiredRetention: 0.9 },
                { id: 5, name: "bunpro 10", desiredRetention: 0.9 },
                { id: 2, name: "bunpro 2", desiredRetention: 0.85 },
                { id: 1, name: "Default", desiredRetention: 0.9 },
            ],
        });
    });

    it("orders by code point, not by locale or UTF-16", async () => {
        // UTF-16 puts the emoji (a surrogate pair, D83D…) before U+FFE0.
        const names = ["😀", "\uFFE0", "é", "z", "Z2"];
        const w = world();
        w.decks = {};
        w.deckPresets = {};
        names.forEach((name, i) => {
            preset(i + 2, name);
            w.decks[`deck ${i}`] = i + 2;
            w.deckPresets[`deck ${i}`] = i + 2;
        });
        const { presets } = await s.preflight();
        expect(presets.map((p) => p.name)).toEqual([
            "z",
            "Z2",
            "é",
            "\uFFE0",
            "😀",
        ]);
    });

    it("needs AnkiConnect's permission, no API key, and FSRS", async () => {
        const w = world();
        w.permission = "denied";
        await expect(s.checkAccess()).rejects.toThrow(
            "AnkiConnect denied this script access.",
        );
        w.permission = "granted";
        w.requireApikey = true;
        await expect(s.checkAccess()).rejects.toThrow(
            "AnkiConnect is set to require an API key",
        );
        w.requireApikey = false;
        w.fsrs = false;
        await expect(s.checkAccess()).rejects.toThrow("FSRS is off.");
        w.fsrs = true;
        await expect(s.checkAccess()).resolves.toBeUndefined();
    });
});

const OPTIONS = {
    deckName: "Bunpro FSRS",
    noteTypeName: "Bunpro FSRS stub",
    desiredRetention: 0.9,
    clonePresetId: 1,
};

describe("checking the choices", () => {
    const check = async (options: Partial<typeof OPTIONS>) =>
        s.validate({ ...OPTIONS, ...options }, await s.preflight());

    it("accepts new names, or an empty deck", async () => {
        expect(await check({})).toEqual([]);
        expect(await check({ deckName: " default " })).toEqual([
            'A preset named "Default" already exists. Choose another deck name.',
        ]);
        world().decks["Empty"] = 7;
        world().deckPresets["Empty"] = 1;
        expect(await check({ deckName: "empty" })).toEqual([]);
    });

    it("refuses deck names Anki would read as an unnamed deck", async () => {
        for (const deckName of ["", "  ", "A::", "A:: ::B"])
            expect(await check({ deckName })).toEqual([
                "The deck name is empty or has an empty part between `::`.",
            ]);
        expect(await check({ deckName: " A :: B " })).toEqual([]);
    });

    it("refuses a deck that has cards", async () => {
        setup([{ gp: 1, next: null }]);
        expect(await check({ deckName: "BUNPRO" })).toEqual([
            'Deck "Bunpro" already exists and has 1 cards. Choose another name, or use "Link existing" if it holds your stubs.',
        ]);
    });

    it("refuses an empty or taken note type name", async () => {
        expect(await check({ noteTypeName: " " })).toEqual([
            "The note type name is empty.",
        ]);
        expect(await check({ noteTypeName: " basic" })).toEqual([
            'Note type "Basic" already exists. Choose another name.',
        ]);
    });

    it("needs a retention from 0.70 to 0.99 and a preset to clone", async () => {
        for (const desiredRetention of [0.7, 0.99])
            expect(await check({ desiredRetention })).toEqual([]);
        for (const desiredRetention of [0.69, 0.995, NaN])
            expect(await check({ desiredRetention })).toEqual([
                "Desired retention must be between 0.70 and 0.99.",
            ]);
        preset(2, "Other");
        world().decks["Other"] = 5;
        world().deckPresets["Other"] = 2;
        expect(await check({ clonePresetId: 2 })).toEqual([]);
        expect(await check({ clonePresetId: 99 })).toEqual([
            "Choose a preset to clone.",
        ]);
    });
});

describe("creating", () => {
    async function create(options: Partial<typeof OPTIONS> = {}) {
        const log: string[] = [];
        const state = await s.preflight();
        world().anki.length = 0;
        const result = s
            .createNew({ ...OPTIONS, ...options }, state, (line) =>
                log.push(line),
            )
            .then(
                (link) => ({ link, error: null }),
                (error: unknown) => ({ link: null, error }),
            );
        return { ...(await result), log };
    }

    it("creates deck, preset and note type, and checks them", async () => {
        const { link, log } = await create({
            deckName: " Bunpro :: FSRS ",
            noteTypeName: " Stub ",
            desiredRetention: 0.87,
        });
        expect(link).toEqual({
            deckId: 10,
            deckName: "Bunpro::FSRS",
            noteTypeId: 4,
            noteTypeName: "Stub",
            linkedAt: new Date(NOW).toISOString(),
            bunproUserId: 1,
            bunproUsername: "user1",
        });
        expect(log).toEqual([
            'Created deck "Bunpro::FSRS".',
            'Created preset "Bunpro::FSRS".',
            'Created note type "Stub".',
            "Checked everything in Anki.",
        ]);
        const w = world();
        expect(w.presets.get(2)).toEqual({
            id: 2,
            name: "Bunpro::FSRS",
            new: { delays: [3], perDay: 0 },
            rev: { perDay: 0 },
            lapse: { delays: [10] },
            desiredRetention: 0.87,
            fsrsParams6: [],
            sm2Retention: 0.9,
        });
        expect(w.deckPresets["Bunpro::FSRS"]).toBe(2);
        expect(w.noteTypes["Stub"]?.fields).toEqual([
            "ReviewId",
            "ReviewableType",
            "ReviewableId",
            "Name",
            "Link",
            "BridgeState",
        ]);
    });

    it("uses an empty deck of that name", async () => {
        world().decks["Empty"] = 7;
        world().deckPresets["Empty"] = 1;
        const { link, log } = await create({ deckName: "empty" });
        expect(link).toMatchObject({ deckId: 7, deckName: "Empty" });
        expect(log[0]).toBe('Using empty deck "Empty".');
        expect(world().deckPresets["Empty"]).toBe(2);
    });

    it("links without the Bunpro account if Bunpro can't say", async () => {
        world().failPaths.set("/user", 500);
        const { link } = await create();
        expect(link).not.toHaveProperty("bunproUserId");
    });

    it("refuses a deck name validate would refuse", async () => {
        const { error } = await create({ deckName: "::" });
        expect(error).toEqual(new Error("The deck name isn't valid."));
        expect(world().anki).toEqual([]);
    });

    it("stops without undoing anything if the deck can't be created", async () => {
        world().before.createDeck = () => {
            throw new Error("no");
        };
        const { error, log } = await create();
        expect(String(error)).toBe("AnkiError: AnkiConnect createDeck: no");
        expect(log).toEqual([]);
    });

    it("deletes the new deck if the preset can't be made", async () => {
        world().before.cloneDeckConfigId = () => false;
        const { error, log } = await create();
        expect(String(error)).toBe("AnkiError: Couldn't create the preset.");
        expect(world().anki).toEqual([
            "create deck Bunpro FSRS",
            "delete decks Bunpro FSRS",
        ]);
        expect(log.at(-1)).toBe("Undid the changes made so far.");
        expect(world().decks).not.toHaveProperty("Bunpro FSRS");
    });

    it("removes the preset, then gives an existing deck its preset back", async () => {
        world().decks["Empty"] = 7;
        world().deckPresets["Empty"] = 1;
        world().before.setDeckConfigId = () => false;
        const { error } = await create({ deckName: "Empty" });
        expect(String(error)).toBe(
            "AnkiError: Couldn't assign the preset to the deck.",
        );
        expect(world().anki).toEqual([
            "clone preset 1 as 2",
            "remove preset 2",
            "set preset Empty 1",
        ]);
        expect(world().presets.has(2)).toBe(false);
    });

    it("rolls back if the deck didn't get the preset", async () => {
        world().before.setDeckConfigId = () => true;
        const { error } = await create();
        expect(String(error)).toBe(
            "AnkiError: The deck didn't get the new preset.",
        );
        expect(world().anki).toEqual([
            "create deck Bunpro FSRS",
            "clone preset 1 as 2",
            "remove preset 2",
            "delete decks Bunpro FSRS",
        ]);
    });

    it("works with a clone that has all the settings already (one of a stub deck's preset)", async () => {
        const first = await create();
        expect(first.error).toBeNull();
        const { error, log } = await create({
            deckName: "Second",
            noteTypeName: "Second stub",
            clonePresetId: 2,
        });
        expect(error).toBeNull();
        expect(log).toContain('Created preset "Second".');
        expect(world().presets.get(3)).toEqual({
            ...world().presets.get(2),
            id: 3,
            name: "Second",
        });
        expect(world().anki).not.toContain("save preset 3");
    });

    it("rolls back if the preset's settings weren't saved", async () => {
        world().before.saveDeckConfig = () => false;
        const { error } = await create();
        expect(String(error)).toBe(
            "AnkiError: Couldn't save the preset's settings.",
        );
        expect(world().anki.at(-1)).toBe("delete decks Bunpro FSRS");
    });

    it("rolls back if the note type can't be created, and goes on past an undo that fails", async () => {
        const w = world();
        w.before.createModel = () => {
            throw new Error("name taken");
        };
        w.before.removeDeckConfigId = () => {
            throw new Error("busy");
        };
        const { error, log } = await create();
        expect(String(error)).toBe(
            "AnkiError: AnkiConnect createModel: name taken",
        );
        expect(log.slice(-2)).toEqual([
            "Couldn't undo a step: AnkiError: AnkiConnect removeDeckConfigId: busy",
            "Undid the changes made so far.",
        ]);
        expect(w.anki.at(-1)).toBe("delete decks Bunpro FSRS");
    });

    it("reports, without undoing, what the check finds wrong", async () => {
        const w = world();
        // Nothing saved; the rest read back wrong.
        w.before.saveDeckConfig = () => true;
        w.before.createModel = () => {
            w.before.deckNamesAndIds = () => ({});
            w.before.modelNamesAndIds = () => ({});
            w.before.modelFieldNames = () => ["Front"];
            return undefined;
        };
        const { error, log } = await create({ desiredRetention: 0.8 });
        expect(String(error)).toBe(
            "AnkiError: Created, but the check failed: deck ID doesn't match; preset's steps weren't saved; preset's daily limits weren't saved; preset's desired retention wasn't saved; note type ID doesn't match; note type fields don't match. Fix it in Anki or delete the deck, preset and note type and try again.",
        );
        expect(log.at(-1)).toBe('Created note type "Bunpro FSRS stub".');
        expect(w.noteTypes).toHaveProperty("Bunpro FSRS stub");
    });

    it.each([
        [{ id: 1 }, "deck has a different preset"],
        [{ lapse: { delays: [5] } }, "preset's steps weren't saved"],
        [{ rev: { perDay: 9 } }, "preset's daily limits weren't saved"],
        [
            { new: { delays: [3], perDay: 5 } },
            "preset's daily limits weren't saved",
        ],
        [
            { desiredRetention: undefined },
            "preset's desired retention wasn't saved",
        ],
    ])("checks the preset it reads back: %j", async (change, problem) => {
        const w = world();
        w.before.createModel = () => {
            w.before.getDeckConfig = () => ({
                ...w.presets.get(2),
                ...change,
            });
            return undefined;
        };
        const { error } = await create();
        expect(String(error)).toContain(`check failed: ${problem}.`);
    });
});
