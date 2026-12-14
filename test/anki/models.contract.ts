import { expect } from "vitest";

import { STUB_TYPE_FIELDS } from "../fakes/world";
import { type Client, makeModel, next, scenario } from "./backend";

const template = { Name: "Card 1", Front: "{{Name}}", Back: "{{FrontSide}}" };

const create = (anki: Client, modelName: string, cardTemplates: object[]) =>
    anki.call<{ id: number; name: string }>("createModel", {
        modelName,
        inOrderFields: STUB_TYPE_FIELDS,
        cardTemplates,
    });

scenario("createModel's note type is listed with its fields", async (anki) => {
    const name = `Contract type ${next()}`;
    const model = await create(anki, name, [template]);
    expect(typeof model.id).toBe("number");
    expect(model.name).toBe(name);
    const models = await anki.call<Record<string, number>>("modelNamesAndIds");
    expect(models[name]).toBe(model.id);
    expect(await anki.call<string[]>("modelNames")).toContain(name);
    expect(await anki.call("modelFieldNames", { modelName: name })).toEqual(
        STUB_TYPE_FIELDS,
    );
});

scenario("createModel refuses no templates and a name in use", async (anki) => {
    const name = `Contract type ${next()}`;
    expect(
        await anki.callError("createModel", {
            modelName: name,
            inOrderFields: STUB_TYPE_FIELDS,
            cardTemplates: [],
        }),
    ).toBe("Must provide at least one card for cardTemplates");
    const { name: used } = await makeModel(anki);
    expect(
        await anki.callError("createModel", {
            modelName: used,
            inOrderFields: STUB_TYPE_FIELDS,
            cardTemplates: [template],
        }),
    ).toBe("Model name already exists");
});

scenario("createModel refuses a name in use in another case", async (anki) => {
    const { name } = await makeModel(anki);
    expect(
        await anki.callError("createModel", {
            modelName: name.toUpperCase(),
            inOrderFields: STUB_TYPE_FIELDS,
            cardTemplates: [template],
        }),
    ).toBe("Model name already exists");
});

scenario(
    "modelFieldNames of an unknown note type names it in the error",
    async (anki) => {
        const name = `Contract nobody ${next()}`;
        expect(
            await anki.callError("modelFieldNames", { modelName: name }),
        ).toBe(`model was not found: ${name}`);
    },
);
