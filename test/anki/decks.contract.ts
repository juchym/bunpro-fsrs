import { expect } from "vitest";

import {
    type Client,
    makeDeck,
    makeModel,
    next,
    realOnly,
    scenario,
} from "./backend";

/** The parts of an AnkiConnect deck preset the script reads. */
interface Preset {
    id: number;
    name: string;
    desiredRetention: number;
    new: { delays: number[]; perDay: number };
    rev: { perDay: number };
    fsrsParams6: number[];
}

const getConfig = (anki: Client, deck: string) =>
    anki.call<Preset>("getDeckConfig", { deck });

scenario("createDeck's ID is the one deckNamesAndIds lists", async (anki) => {
    const deck = await makeDeck(anki);
    expect(deck.id).toEqual(expect.any(Number));
    const decks = await anki.call<Record<string, number>>("deckNamesAndIds");
    expect(decks[deck.name]).toBe(deck.id);
});

scenario(
    "createDeck with another case of a name gives the same deck",
    async (anki) => {
        const deck = await makeDeck(anki);
        const again = await anki.call<number>("createDeck", {
            deck: deck.name.toUpperCase(),
        });
        expect(again).toBe(deck.id);
        const decks =
            await anki.call<Record<string, number>>("deckNamesAndIds");
        const same = Object.keys(decks).filter(
            (name) => name.toLowerCase() === deck.name.toLowerCase(),
        );
        expect(same).toEqual([deck.name]);
    },
);

scenario("getDeckConfig gives a new deck the default preset", async (anki) => {
    const deck = await makeDeck(anki);
    const config = await getConfig(anki, deck.name);
    expect(typeof config.id).toBe("number");
    expect(typeof config.name).toBe("string");
    expect(typeof config.desiredRetention).toBe("number");
    expect(Array.isArray(config.new.delays)).toBe(true);
    expect(typeof config.new.perDay).toBe("number");
    expect(typeof config.rev.perDay).toBe("number");
    expect(Array.isArray(config.fsrsParams6)).toBe(true);
    expect(config.id).toBe((await getConfig(anki, "Default")).id);
});

scenario(
    "getDeckConfig finds a deck whatever the case of its name",
    async (anki) => {
        const deck = await makeDeck(anki);
        const config = await getConfig(anki, deck.name.toUpperCase());
        expect(config.id).toBe((await getConfig(anki, deck.name)).id);
    },
);

scenario("getDeckConfig of an unknown deck gives false", async (anki) => {
    const result = await anki.call("getDeckConfig", {
        deck: `Contract nobody ${next()}`,
    });
    expect(result).toBe(false);
});

/** A new deck on a clone of the default preset. */
async function presetDeck(anki: Client, name: string) {
    const deck = await makeDeck(anki);
    const id = await anki.call<number>("cloneDeckConfigId", {
        name,
        cloneFrom: 1,
    });
    const set = await anki.call("setDeckConfigId", {
        decks: [deck.name],
        configId: id,
    });
    return { deck, id, set };
}

scenario(
    "cloneDeckConfigId and setDeckConfigId give a deck a preset",
    async (anki) => {
        const name = `Contract preset ${next()}`;
        const { deck, id, set } = await presetDeck(anki, name);
        expect(set).toBe(true);
        expect(id).toEqual(expect.any(Number));
        const config = await getConfig(anki, deck.name);
        expect(config).toMatchObject({ id, name });
        const source = await getConfig(anki, "Default");
        expect(config.desiredRetention).toBe(source.desiredRetention);
    },
);

scenario(
    "cloneDeckConfigId and setDeckConfigId refuse unknown presets",
    async (anki) => {
        const clone = await anki.call("cloneDeckConfigId", {
            name: `Contract preset ${next()}`,
            cloneFrom: 424242,
        });
        expect(clone).toBe(false);
        const deck = await makeDeck(anki);
        const set = await anki.call("setDeckConfigId", {
            decks: [deck.name],
            configId: 424242,
        });
        expect(set).toBe(false);
        expect((await getConfig(anki, deck.name)).id).toBe(
            (await getConfig(anki, "Default")).id,
        );
    },
);

scenario("setDeckConfigId for an unknown deck gives false", async (anki) => {
    const id = await anki.call<number>("cloneDeckConfigId", {
        name: `Contract preset ${next()}`,
        cloneFrom: 1,
    });
    const set = await anki.call("setDeckConfigId", {
        decks: [`Contract nobody ${next()}`],
        configId: id,
    });
    expect(set).toBe(false);
});

scenario("saveDeckConfig's desiredRetention reads back", async (anki) => {
    const { deck } = await presetDeck(anki, `Contract preset ${next()}`);
    const config = await getConfig(anki, deck.name);
    const saved = await anki.call("saveDeckConfig", {
        config: { ...config, desiredRetention: 0.8 },
    });
    expect(saved).toBe(true);
    expect((await getConfig(anki, deck.name)).desiredRetention).toBe(0.8);
});

scenario("saveDeckConfig of an unchanged preset gives false", async (anki) => {
    const { deck } = await presetDeck(anki, `Contract preset ${next()}`);
    const config = await getConfig(anki, deck.name);
    const save = (perDay: number) =>
        anki.call("saveDeckConfig", {
            config: { ...config, new: { ...config.new, perDay } },
        });
    expect(await save(config.new.perDay)).toBe(false);
    expect(await save(config.new.perDay + 1)).toBe(true);
    expect(await save(config.new.perDay + 1)).toBe(false);
});

scenario("removeDeckConfigId puts its decks back on preset 1", async (anki) => {
    const { deck, id } = await presetDeck(anki, `Contract preset ${next()}`);
    expect(await anki.call("removeDeckConfigId", { configId: id })).toBe(true);
    expect((await getConfig(anki, deck.name)).id).toBe(1);
});

scenario(
    "removeDeckConfigId of an unknown preset gives false",
    async (anki) => {
        const result = await anki.call("removeDeckConfigId", {
            configId: 424242,
        });
        expect(result).toBe(false);
    },
);

scenario("deleteDecks needs cardsToo", async (anki) => {
    const deck = await makeDeck(anki);
    const error = await anki.callError("deleteDecks", { decks: [deck.name] });
    expect(error).toBe(
        "Since Anki 2.1.28 it's not possible to delete decks without deleting cards as well",
    );
    const result = await anki.call("deleteDecks", {
        decks: [deck.name],
        cardsToo: true,
    });
    expect(result).toBeNull();
    const decks = await anki.call<Record<string, number>>("deckNamesAndIds");
    expect(Object.keys(decks)).not.toContain(deck.name);
});

realOnly(
    "deckNameFromId and modelNameFromId give the names, and fail for unknown IDs",
    "the fake always answers 'Bunpro' and 'Bunpro stub'",
    async (anki) => {
        const deck = await makeDeck(anki);
        const model = await makeModel(anki);
        expect(await anki.call("deckNameFromId", { deckId: deck.id })).toBe(
            deck.name,
        );
        expect(await anki.call("modelNameFromId", { modelId: model.id })).toBe(
            model.name,
        );
        expect(await anki.callError("deckNameFromId", { deckId: 5 })).toBe(
            "deck was not found: 5",
        );
        expect(await anki.callError("modelNameFromId", { modelId: 5 })).toBe(
            "model was not found: 5",
        );
    },
);
