import { expect } from "vitest";

import { STUB_TYPE_FIELDS } from "../fakes/world";
import {
    makeCard,
    makeDeck,
    makeModel,
    newCard,
    next,
    realOnly,
    scenario,
} from "./backend";

interface NoteInfo {
    noteId: number;
    modelName: string;
    fields: Record<string, { value: string; order: number }>;
    cards: number[];
}

interface CardInfo {
    cardId: number;
    note: number;
    queue: number;
    type: number;
    interval: number;
    fields: Record<string, { value: string; order: number }>;
}

scenario("addNote's card is found by its note and fields", async (anki) => {
    const { n, note, card } = await newCard(anki);
    expect(note).toEqual(expect.any(Number));
    for (const query of [`nid:${note}`, `ReviewId:${n}`, `ReviewableId:${n}`]) {
        expect(await anki.call("findCards", { query })).toEqual([card]);
    }
    expect(
        await anki.call("findCards", { query: `ReviewId:${next()}` }),
    ).toEqual([]);
});

scenario(
    "notesInfo gives a note's fields in order, with its card",
    async (anki) => {
        const { n, note, card } = await newCard(anki);
        const [info] = await anki.call<NoteInfo[]>("notesInfo", {
            notes: [note],
        });
        expect(info).toMatchObject({ noteId: note, cards: [card] });
        expect(info?.fields["ReviewId"]).toEqual({
            value: String(n),
            order: 0,
        });
        expect(Object.keys(info?.fields ?? {})).toEqual(STUB_TYPE_FIELDS);
        expect(
            Object.values(info?.fields ?? {}).map((field) => field.order),
        ).toEqual(STUB_TYPE_FIELDS.map((_, order) => order));
    },
);

scenario("cardsInfo gives a new card queue 0 and type 0", async (anki) => {
    const { n, note, card } = await newCard(anki);
    const [info] = await anki.call<CardInfo[]>("cardsInfo", { cards: [card] });
    expect(info).toMatchObject({ cardId: card, note, queue: 0, type: 0 });
    expect(info?.fields["ReviewableId"]).toEqual({
        value: String(n),
        order: 2,
    });
});

scenario("a new card's interval is 0", async (anki) => {
    const { card } = await newCard(anki);
    const [info] = await anki.call<CardInfo[]>("cardsInfo", {
        cards: [card],
    });
    expect(info?.interval).toBe(0);
});

scenario("notesInfo of an unknown note gives an empty object", async (anki) => {
    expect(await anki.call("notesInfo", { notes: [next()] })).toEqual([{}]);
});

scenario("cardsInfo of an unknown card gives an empty object", async (anki) => {
    expect(await anki.call("cardsInfo", { cards: [next()] })).toEqual([{}]);
});

realOnly(
    "addNote puts the note in its deck and note type",
    "the fake puts every note in deck 1 and note type Bunpro stub",
    async (anki) => {
        const deck = await makeDeck(anki);
        const model = await makeModel(anki);
        const { note, card } = await makeCard(anki, deck, model);
        expect(
            await anki.call("findNotes", { query: `did:${deck.id}` }),
        ).toEqual([note]);
        expect(
            await anki.call("findNotes", { query: `mid:${model.id}` }),
        ).toEqual([note]);
        expect(
            await anki.call("findCards", { query: `did:${deck.id}` }),
        ).toEqual([card]);
        const [noteInfo] = await anki.call<NoteInfo[]>("notesInfo", {
            notes: [note],
        });
        expect(noteInfo?.modelName).toBe(model.name);
        const [cardInfo] = await anki.call<(CardInfo & { deckName: string })[]>(
            "cardsInfo",
            { cards: [card] },
        );
        expect(cardInfo?.deckName).toBe(deck.name);
        expect(
            await anki.callError("addNote", {
                note: {
                    deckName: `Contract nobody ${next()}`,
                    modelName: model.name,
                    fields: {},
                },
            }),
        ).toMatch(/^deck was not found: /);
    },
);
