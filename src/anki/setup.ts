/**
 * Setup, path 1 ("Create new"): create a deck, preset and stub note type, then link them.
 */
import { anki, ankiMulti, ankiRpc, AnkiError } from "./connect";
import {
    LEARN_STEP_MINUTES,
    RELEARN_STEP_MINUTES,
    STUB_CSS,
    STUB_FIELDS,
    STUB_TEMPLATE,
} from "./stub";
import { linkAccount } from "@/bunpro/account";
import type { AnkiLink } from "@/storage";

/** The parts of a legacy preset dict that setup reads or writes. */
export interface DeckConfig {
    id: number;
    name: string;
    new: { delays: number[]; perDay: number };
    rev: { perDay: number };
    lapse: { delays: number[] };
    desiredRetention?: number;
    /** 21 numbers once optimised (or copied); empty otherwise. */
    fsrsParams6?: number[];
    /** Historical retention, used by Anki's SM-2 → FSRS conversion. */
    sm2Retention?: number;
    [key: string]: unknown;
}

export interface Preset {
    id: number;
    name: string;
    desiredRetention: number;
}

export interface AnkiState {
    /** Deck name → ID. */
    decks: Record<string, number>;
    noteTypes: string[];
    /** Presets used by at least one deck: AnkiConnect can't list unused ones. */
    presets: Preset[];
}

export interface CreateOptions {
    deckName: string;
    noteTypeName: string;
    desiredRetention: number;
    clonePresetId: number;
}

/** Checks access and FSRS, then reads decks, note types and presets. */
export async function preflight(): Promise<AnkiState> {
    await checkAccess();
    const decks = await anki<Record<string, number>>("deckNamesAndIds");
    const noteTypes = await anki<string[]>("modelNames");
    // One batch; filtered decks have no preset and come back null.
    const configs = await ankiMulti<DeckConfig | false>(
        Object.keys(decks).map((deck) => ({
            action: "getDeckConfig",
            params: { deck },
        })),
    );
    const presets = new Map<number, Preset>();
    for (const config of configs) {
        if (config) {
            presets.set(config.id, {
                id: config.id,
                name: config.name,
                desiredRetention: config.desiredRetention ?? 0.9,
            });
        }
    }
    return {
        decks,
        noteTypes,
        presets: [...presets.values()].sort((a, b) =>
            byCodePoint(a.name, b.name),
        ),
    };
}

/** AnkiConnect lets this script in, and the collection uses FSRS. */
export async function checkAccess(): Promise<void> {
    const permission = await anki<{
        permission: string;
        requireApikey?: boolean;
    }>("requestPermission");
    if (permission.permission !== "granted") {
        throw new AnkiError("AnkiConnect denied this script access.");
    }
    if (permission.requireApikey) {
        throw new AnkiError(
            "AnkiConnect is set to require an API key, which this script doesn't support yet.",
        );
    }
    const { scheduler } = await ankiRpc<{ scheduler: string }>(
        "collection.get",
    );
    if (scheduler !== "fsrs") {
        throw new AnkiError(
            "FSRS is off. Turn it on in any preset's options (it applies to the whole collection), then try again.",
        );
    }
}

/** Anki ignores spaces around `::`; an empty part would create an unnamed deck. */
function normaliseDeckName(name: string): string | null {
    const parts = name.split("::").map((part) => part.trim());
    return parts.some((part) => part === "") ? null : parts.join("::");
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Returns the problems that block creation; empty means go ahead. */
export async function validate(
    options: CreateOptions,
    state: AnkiState,
): Promise<string[]> {
    const problems: string[] = [];
    const deckName = normaliseDeckName(options.deckName);
    if (deckName === null) {
        problems.push(
            "The deck name is empty or has an empty part between `::`.",
        );
    } else {
        const existing = Object.keys(state.decks).find((name) =>
            same(name, deckName),
        );
        if (existing !== undefined) {
            const cards = await anki<number[]>("findCards", {
                query: `did:${state.decks[existing]}`,
            });
            if (cards.length > 0) {
                problems.push(
                    `Deck "${existing}" already exists and has ${cards.length} cards. Choose another name, or use "Link existing" if it holds your stubs.`,
                );
            }
        }
        const preset = state.presets.find((p) => same(p.name, deckName));
        if (preset) {
            problems.push(
                `A preset named "${preset.name}" already exists. Choose another deck name.`,
            );
        }
    }

    const noteTypeName = options.noteTypeName.trim();
    if (noteTypeName === "") {
        problems.push("The note type name is empty.");
    } else {
        const existing = state.noteTypes.find((name) =>
            same(name, noteTypeName),
        );
        if (existing !== undefined) {
            problems.push(
                `Note type "${existing}" already exists. Choose another name.`,
            );
        }
    }

    if (!(
        options.desiredRetention >= 0.7 && options.desiredRetention <= 0.99
    )) {
        problems.push("Desired retention must be between 0.70 and 0.99.");
    }
    if (!state.presets.some((p) => p.id === options.clonePresetId)) {
        problems.push("Choose a preset to clone.");
    }
    return problems;
}

/**
 * Creates deck → preset → note type. The note type comes last because
 * AnkiConnect can't delete note types: any earlier failure is rolled back.
 * Call `validate` first.
 */
export async function createNew(
    options: CreateOptions,
    state: AnkiState,
    log: (line: string) => void,
): Promise<AnkiLink> {
    const typed = normaliseDeckName(options.deckName);
    if (typed === null) throw new Error("The deck name isn't valid.");
    const noteTypeName = options.noteTypeName.trim();
    const existing = Object.entries(state.decks).find(([name]) =>
        same(name, typed),
    );
    // An empty deck whose name differs only in case is used under its own
    // name: the check reads deckNamesAndIds, which has Anki's spelling.
    const deckName = existing?.[0] ?? typed;

    const undo: (() => Promise<unknown>)[] = [];
    let deckId: number;
    let presetId: number;
    try {
        if (existing === undefined) {
            deckId = await anki<number>("createDeck", { deck: deckName });
            undo.push(() =>
                anki("deleteDecks", { decks: [deckName], cardsToo: true }),
            );
            log(`Created deck "${deckName}".`);
        } else {
            deckId = existing[1];
            const previous = await anki<DeckConfig>("getDeckConfig", {
                deck: deckName,
            });
            undo.push(() =>
                anki("setDeckConfigId", {
                    decks: [deckName],
                    configId: previous.id,
                }),
            );
            log(`Using empty deck "${deckName}".`);
        }

        const cloned = await anki<number | false>("cloneDeckConfigId", {
            name: deckName,
            cloneFrom: options.clonePresetId,
        });
        if (cloned === false)
            throw new AnkiError("Couldn't create the preset.");
        presetId = cloned;
        // Runs before the deck is deleted or given back its old preset (undo is reversed).
        undo.push(() => anki("removeDeckConfigId", { configId: presetId }));
        if (
            !(await anki<boolean>("setDeckConfigId", {
                decks: [deckName],
                configId: presetId,
            }))
        ) {
            throw new AnkiError("Couldn't assign the preset to the deck.");
        }

        const config = await anki<DeckConfig>("getDeckConfig", {
            deck: deckName,
        });
        if (config.id !== presetId)
            throw new AnkiError("The deck didn't get the new preset.");
        const cloneOf = JSON.stringify(config);
        // One learning step: a lesson's Again → Good graduates. Defaults
        // only; the bridge works with any steps.
        config.new.delays = [LEARN_STEP_MINUTES];
        config.new.perDay = 0;
        config.rev.perDay = 0;
        config.lapse.delays = [RELEARN_STEP_MINUTES];
        config.desiredRetention = options.desiredRetention;
        // AnkiConnect refuses to save a preset that nothing changes in, as a
        // clone of another stub deck's.
        if (
            JSON.stringify(config) !== cloneOf &&
            !(await anki<boolean>("saveDeckConfig", { config }))
        ) {
            throw new AnkiError("Couldn't save the preset's settings.");
        }
        log(`Created preset "${deckName}".`);
    } catch (error) {
        await rollBack(undo, log);
        throw error;
    }

    let noteTypeId: number;
    try {
        const model = await anki<{ id: number }>("createModel", {
            modelName: noteTypeName,
            inOrderFields: [...STUB_FIELDS],
            cardTemplates: [STUB_TEMPLATE],
            css: STUB_CSS,
        });
        noteTypeId = model.id;
        log(`Created note type "${noteTypeName}".`);
    } catch (error) {
        await rollBack(undo, log);
        throw error;
    }

    await verify(deckName, deckId, presetId, noteTypeName, noteTypeId, options);
    log("Checked everything in Anki.");
    return {
        deckId,
        deckName,
        noteTypeId,
        noteTypeName,
        linkedAt: new Date().toISOString(),
        ...(await linkAccount()),
    };
}

async function rollBack(
    undo: (() => Promise<unknown>)[],
    log: (line: string) => void,
) {
    for (const step of undo.reverse()) {
        try {
            await step();
        } catch (error) {
            log(`Couldn't undo a step: ${String(error)}`);
        }
    }
    if (undo.length > 0) log("Undid the changes made so far.");
}

/** Reads everything back. The note type can't be removed, so failures are reported, not undone. */
async function verify(
    deckName: string,
    deckId: number,
    presetId: number,
    noteTypeName: string,
    noteTypeId: number,
    options: CreateOptions,
) {
    const problems: string[] = [];
    const decks = await anki<Record<string, number>>("deckNamesAndIds");
    if (decks[deckName] !== deckId) problems.push("deck ID doesn't match");
    const config = await anki<DeckConfig>("getDeckConfig", { deck: deckName });
    if (config.id !== presetId) problems.push("deck has a different preset");
    // That the defaults were saved (the user may change them later).
    if (
        config.new.delays.join() !== String(LEARN_STEP_MINUTES) ||
        config.lapse.delays.join() !== String(RELEARN_STEP_MINUTES)
    )
        problems.push("preset's steps weren't saved");
    if (config.new.perDay !== 0 || config.rev.perDay !== 0)
        problems.push("preset's daily limits weren't saved");
    if (
        Math.abs((config.desiredRetention ?? 0) - options.desiredRetention) >
        0.001
    ) {
        problems.push("preset's desired retention wasn't saved");
    }
    const models = await anki<Record<string, number>>("modelNamesAndIds");
    if (models[noteTypeName] !== noteTypeId)
        problems.push("note type ID doesn't match");
    const fields = await anki<string[]>("modelFieldNames", {
        modelName: noteTypeName,
    });
    if (fields.join("\n") !== STUB_FIELDS.join("\n"))
        problems.push("note type fields don't match");
    if (problems.length > 0) {
        throw new AnkiError(
            `Created, but the check failed: ${problems.join("; ")}. Fix it in Anki or delete the deck, preset and note type and try again.`,
        );
    }
}

/**
 * Anki's name order: case-insensitive, by Unicode code point (not locale).
 * UTF-8 bytes sort in code point order.
 */
function byCodePoint(a: string, b: string): number {
    const utf8 = new TextEncoder();
    const x = utf8.encode(a.toLowerCase());
    const y = utf8.encode(b.toLowerCase());
    for (const [i, byte] of x.entries()) {
        const other = y[i];
        if (other === undefined) return 1; // b is a prefix of a
        if (byte !== other) return byte - other;
    }
    return x.length - y.length;
}
