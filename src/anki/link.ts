/**
 * Setup, path 2 ("Link existing"): the user picks a deck, the script checks it
 * holds bridge stubs for the signed-in Bunpro account, and links it.
 */
import { anki, ankiMulti, AnkiError, type Gone, isFound } from "./connect";
import { checkAccess } from "./setup";
import { STUB_FIELDS, UPGRADE_HINT } from "./stub";
import { stubFields } from "./stubs";
import { linkAccount } from "@/bunpro/account";
import { fetchReviewsFor, itemKey } from "@/bunpro/items";
import { masterPlusWarning } from "@/bunpro/settings";
import { type AnkiLink, stageRule } from "@/storage";
import { plural } from "@/util";

interface NoteInfo {
    noteId: number;
    modelName: string;
    fields: Record<string, { value: string; order: number }>;
    cards: number[];
}

export interface DeckOption {
    name: string;
    id: number;
}

const isStubType = (fieldNames: string[]) =>
    STUB_FIELDS.every((field) => fieldNames.includes(field));

/** Every deck, in Anki's order. Checks access and FSRS first, so linking can work. */
export async function listDecks(): Promise<DeckOption[]> {
    await checkAccess();
    const decks = await anki<Record<string, number>>("deckNamesAndIds");
    // AnkiConnect lists decks in Anki's own order.
    return Object.entries(decks).map(([name, id]) => ({ name, id }));
}

export interface LinkCheck {
    deck: { name: string; id: number };
    noteType: { name: string; id: number } | null;
    stubCount: number;
    /** Prevent linking. */
    problems: string[];
    /** Shown; the user decides. */
    warnings: string[];
    /** Account check: stubs whose ReviewId is one of the user's reviews. */
    found: number;
    /** Stubs whose item has a new review (a safeguard: reset and remove/re-add keep the id, checked 2026-12-15): syncing follows it. */
    renewed: number;
    /** Stubs with no review for their item in this account. */
    missing: { noteId: number; name: string }[];
}

export async function checkDeck(deck: {
    name: string;
    id: number;
}): Promise<LinkCheck> {
    await checkAccess();
    const check: LinkCheck = {
        deck,
        noteType: null,
        stubCount: 0,
        problems: [],
        warnings: [],
        found: 0,
        renewed: 0,
        missing: [],
    };

    // 1. Stubs: one note type with the stub fields; anything else is a warning.
    const noteIds = await anki<number[]>("findNotes", {
        query: `did:${deck.id}`,
    });
    const info =
        noteIds.length > 0
            ? await anki<(NoteInfo | Gone)[]>("notesInfo", { notes: noteIds })
            : [];
    // A note deleted since it was found comes back empty.
    const notes = info.filter(isFound);
    const byType = new Map<string, NoteInfo[]>();
    for (const note of notes) {
        const list = byType.get(note.modelName) ?? [];
        list.push(note);
        byType.set(note.modelName, list);
    }
    // Every list has a note: one is enough to see the type's fields.
    const stubTypes = [...byType].filter(
        ([, [first]]) => first && isStubType(Object.keys(first.fields)),
    );
    if (stubTypes.length > 1) {
        check.problems.push(
            `Deck "${deck.name}" has stubs of ${stubTypes.length} note types (${stubTypes
                .map(([name]) => name)
                .join(", ")}). Move or convert them so only one is left.`,
        );
        return check;
    }
    const noteTypes = await anki<Record<string, number>>("modelNamesAndIds");
    let stubs: NoteInfo[] = [];
    const [stubType] = stubTypes;
    if (stubType) {
        const [name, list] = stubType;
        const id = noteTypes[name];
        if (id === undefined) {
            // Renamed or deleted since the notes were read.
            check.problems.push(
                `Note type "${name}" isn't in Anki any more. Check again.`,
            );
            return check;
        }
        check.noteType = { name, id };
        stubs = list;
    } else {
        // No stubs (all unbridged, or unlinked with "delete stubs"): link the
        // collection's one stub note type, if there is exactly one.
        const found = await stubNoteTypes(noteTypes);
        const [only] = found;
        if (!only || found.length > 1) {
            check.problems.push(
                found.length === 0
                    ? `Deck "${deck.name}" has no stub notes, and no note type has the stub fields (${STUB_FIELDS.join(", ")}). ${UPGRADE_HINT}; otherwise use "Create new".`
                    : `Deck "${deck.name}" has no stub notes, and several note types have the stub fields (${found
                          .map((n) => n.name)
                          .join(
                              ", ",
                          )}). Add a stub of the right one to the deck, or use "Create new".`,
            );
            return check;
        }
        check.noteType = only;
        check.warnings.push(
            `Deck "${deck.name}" has no stubs yet: it will use note type "${only.name}". Bridge items from their pages or decks.`,
        );
    }
    check.stubCount = stubs.length;
    const others = notes.length - stubs.length;
    if (others > 0) {
        check.warnings.push(
            `The deck also has ${plural(others, "other note")}. The bridge ignores them, but they use the same preset as the stubs.`,
        );
    }

    // 2. Account: every stub's ReviewId among the signed-in user's reviews.
    if (stubs.length > 0) await checkAccount(stubs, check);

    // 3. FSRS: checked by checkAccess above. The preset is the user's (steps,
    // retention, parameters): the bridge follows whatever Anki schedules.

    // 4. Bunpro's Master+ (a note only; reading it may fail harmlessly).
    const masterPlus = await masterPlusWarning(stageRule.load()).catch(
        () => null,
    );
    if (masterPlus) check.warnings.push(masterPlus);
    return check;
}

/** Note types with the stub fields (one batched request for all fields). */
async function stubNoteTypes(
    noteTypes: Record<string, number>,
): Promise<{ name: string; id: number }[]> {
    const types = Object.entries(noteTypes);
    const fields = await ankiMulti<string[]>(
        types.map(([modelName]) => ({
            action: "modelFieldNames",
            params: { modelName },
        })),
    );
    return types
        .filter((_, i) => isStubType(fields[i] ?? []))
        .map(([name, id]) => ({ name, id }));
}

async function checkAccount(notes: NoteInfo[], check: LinkCheck) {
    const stubs = notes.map((note) => ({
        noteId: note.noteId,
        ...stubFields(note.fields),
    }));
    // Only the stubs' own items: one small request per 100 stubs.
    const reviews = await fetchReviewsFor(
        stubs.flatMap((stub) => (stub.item ? [stub.item] : [])),
    );
    const byId = new Map(reviews.map((r) => [r.id, r]));
    const reviewed = new Set(reviews.map((r) => itemKey(r.item)));

    for (const stub of stubs) {
        const key = stub.item && itemKey(stub.item);
        const review = byId.get(stub.reviewId);
        if (review && key === itemKey(review.item)) check.found++;
        else if (key && reviewed.has(key)) check.renewed++;
        else
            check.missing.push({
                noteId: stub.noteId,
                name: stub.name || `note ${stub.noteId}`,
            });
    }

    if (check.found === 0 && check.renewed === 0) {
        check.warnings.push(
            "None of the stubs match a review in the Bunpro account you're signed in to. They were probably made on another account.",
        );
    } else if (check.missing.length > 0) {
        check.warnings.push(
            `${plural(check.missing.length, "stub")} ${check.missing.length === 1 ? "has" : "have"} no review in this account (removed from reviews on Bunpro?). They stay in Anki but won't be bridged.`,
        );
    }
}

/** The link to store for a checked deck. */
export async function link(check: LinkCheck): Promise<AnkiLink> {
    if (check.problems.length > 0 || !check.noteType) {
        throw new AnkiError("This deck can't be linked.");
    }
    return {
        deckId: check.deck.id,
        deckName: check.deck.name,
        noteTypeId: check.noteType.id,
        noteTypeName: check.noteType.name,
        linkedAt: new Date().toISOString(),
        ...(await linkAccount()),
    };
}
