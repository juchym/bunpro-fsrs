import { expect } from "vitest";

import { STUB_TYPE_FIELDS } from "../fakes/world";
import { makeDeck, newCard, next, scenario } from "./backend";

interface NoteInfo {
    fields: Record<string, { value: string }>;
}

const fieldsOf = async (
    anki: { call<T>(action: string, params?: object): Promise<T> },
    note: number,
) => {
    const [info] = await anki.call<NoteInfo[]>("notesInfo", { notes: [note] });
    return info?.fields ?? {};
};

scenario("updateNoteFields changes the fields it is given", async (anki) => {
    const { note, card } = await newCard(anki);
    const counts = JSON.stringify({ times_studied: 4, misses: 1 });
    const reviewId = String(next());
    const result = await anki.call("updateNoteFields", {
        note: {
            id: note,
            fields: { BunproCounts: counts, ReviewId: reviewId },
        },
    });
    expect(result).toBeNull();
    const fields = await fieldsOf(anki, note);
    expect(fields["BunproCounts"]?.value).toBe(counts);
    expect(fields["ReviewId"]?.value).toBe(reviewId);
    expect(
        await anki.call("findCards", { query: `ReviewId:${reviewId}` }),
    ).toEqual([card]);
});

scenario(
    "updateNoteFields ignores a field the note type lacks",
    async (anki) => {
        const deck = await makeDeck(anki);
        const modelName = `Contract type ${next()}`;
        const old = STUB_TYPE_FIELDS.filter((name) => name !== "BunproCounts");
        await anki.call("createModel", {
            modelName,
            inOrderFields: old,
            cardTemplates: [
                { Name: "Card 1", Front: "{{Name}}", Back: "{{FrontSide}}" },
            ],
        });
        const n = next();
        const note = await anki.call<number>("addNote", {
            note: {
                deckName: deck.name,
                modelName,
                fields: {
                    ReviewId: String(n),
                    ReviewableType: "GrammarPoint",
                    ReviewableId: String(n),
                    Name: "old",
                    Link: "",
                },
            },
        });
        const result = await anki.call("updateNoteFields", {
            note: { id: note, fields: { BunproCounts: "{}" } },
        });
        expect(result).toBeNull();
        expect(Object.keys(await fieldsOf(anki, note))).toEqual(old);
    },
);

scenario("updateNoteFields of an unknown note says so", async (anki) => {
    const id = next();
    expect(
        await anki.callError("updateNoteFields", {
            note: { id, fields: { Name: "x" } },
        }),
    ).toBe(`Note was not found: ${id}`);
});

scenario(
    "deleteNotes removes the note and its card, and ignores unknown ones",
    async (anki) => {
        const { n, note } = await newCard(anki);
        expect(await anki.call("deleteNotes", { notes: [note] })).toBeNull();
        expect(
            await anki.call("findCards", { query: `ReviewId:${n}` }),
        ).toEqual([]);
        expect(await anki.call("deleteNotes", { notes: [note] })).toBeNull();
    },
);

scenario("multi gives each action its own result or error", async (anki) => {
    const { name } = await makeDeck(anki);
    const results = await anki.call<
        { result: unknown; error: string | null }[]
    >("multi", {
        actions: [
            { action: "getDeckConfig", params: { deck: name }, version: 6 },
            {
                action: "modelFieldNames",
                params: { modelName: `Contract nobody ${next()}` },
                version: 6,
            },
            { action: "noSuchAction", version: 6 },
            { action: "modelNames", version: 6 },
        ],
    });
    expect(results).toHaveLength(4);
    expect(results[0]).toMatchObject({ result: { id: 1 }, error: null });
    for (const failed of [results[1], results[2]]) {
        expect(failed?.result).toBeNull();
        expect(failed?.error).toEqual(expect.any(String));
    }
    expect(results[3]?.error).toBeNull();
    expect(Array.isArray(results[3]?.result)).toBe(true);
});

scenario("an unknown action fails", async (anki) => {
    expect(await anki.callError("noSuchAction")).toEqual(expect.any(String));
});
