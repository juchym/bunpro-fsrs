/**
 * Setup, path 2 ("Link existing"): the user picks a deck, the script checks it
 * holds bridge stubs for the signed-in Bunpro account, and links it.
 */
import { anki, ankiMulti, AnkiError } from "./connect";
import { checkAccess } from "./setup";
import { STUB_FIELDS } from "./stub";
import { stubFields } from "./stubs";
import { linkAccount } from "@/bunpro/account";
import { fetchReviewsFor } from "@/bunpro/items";
import { isReviewableType, type ReviewableType } from "@/bunpro/reviews";
import { masterPlusWarning } from "@/bunpro/settings";
import type { AnkiLink } from "@/storage";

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

/** A stub whose review was replaced: same item, new review ID. */
export interface Recovery {
    noteId: number;
    name: string;
    oldReviewId: number;
    newReviewId: number;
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
    recoveries: Recovery[];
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
        recoveries: [],
        missing: [],
    };

    // 1. Stubs: one note type with the stub fields; anything else is a warning.
    const noteIds = await anki<number[]>("findNotes", {
        query: `did:${deck.id}`,
    });
    const notes =
        noteIds.length > 0
            ? await anki<NoteInfo[]>("notesInfo", { notes: noteIds })
            : [];
    const byType = new Map<string, NoteInfo[]>();
    for (const note of notes) {
        const list = byType.get(note.modelName) ?? [];
        list.push(note);
        byType.set(note.modelName, list);
    }
    const stubTypes = [...byType].filter(([, list]) =>
        isStubType(Object.keys(list[0].fields)),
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
    if (stubTypes.length === 1) {
        const [noteTypeName, list] = stubTypes[0];
        check.noteType = { name: noteTypeName, id: noteTypes[noteTypeName] };
        stubs = list;
    } else {
        // No stubs (all unbridged, or unlinked with "delete stubs"): link the
        // collection's one stub note type, if there is exactly one.
        const found = await stubNoteTypes(noteTypes);
        if (found.length !== 1) {
            check.problems.push(
                found.length === 0
                    ? `Deck "${deck.name}" has no stub notes, and no note type has the stub fields (${STUB_FIELDS.join(", ")}). Use "Create new" instead.`
                    : `Deck "${deck.name}" has no stub notes, and several note types have the stub fields (${found
                          .map((n) => n.name)
                          .join(
                              ", ",
                          )}). Add a stub of the right one to the deck, or use "Create new".`,
            );
            return check;
        }
        check.noteType = found[0];
        check.warnings.push(
            `Deck "${deck.name}" has no stubs yet: it will use note type "${found[0].name}". Bridge items from their pages or decks.`,
        );
    }
    check.stubCount = stubs.length;
    const others = notes.length - stubs.length;
    if (others > 0) {
        check.warnings.push(
            `The deck also has ${others} other note${others === 1 ? "" : "s"}. The bridge ignores them, but they use the same preset as the stubs.`,
        );
    }

    // 2. Account: every stub's ReviewId among the signed-in user's reviews.
    if (stubs.length > 0) await checkAccount(stubs, check);

    // 3. FSRS: checked by checkAccess above. The preset is the user's (steps,
    // retention, parameters): the bridge follows whatever Anki schedules.

    // 5. Bunpro's Master+ (a note only; reading it may fail harmlessly).
    const masterPlus = await masterPlusWarning().catch(() => null);
    if (masterPlus) check.warnings.push(masterPlus);
    return check;
}

/** Note types with the stub fields (one batched request for all fields). */
async function stubNoteTypes(
    noteTypes: Record<string, number>,
): Promise<{ name: string; id: number }[]> {
    const names = Object.keys(noteTypes);
    const fields = await ankiMulti<string[]>(
        names.map((modelName) => ({
            action: "modelFieldNames",
            params: { modelName },
        })),
    );
    return names
        .filter((_, i) => isStubType(fields[i] ?? []))
        .map((name) => ({ name, id: noteTypes[name] }));
}

async function checkAccount(stubs: NoteInfo[], check: LinkCheck) {
    const parsed = stubs.map((note) => ({ note, ...stubFields(note.fields) }));
    // Only the stubs' own items: one small request per 100 stubs.
    const items: { type: ReviewableType; id: number }[] = [];
    for (const { reviewableType: type, reviewableId: id } of parsed) {
        if (isReviewableType(type) && Number.isInteger(id))
            items.push({ type, id });
    }
    const reviews = await fetchReviewsFor(items);
    const byId = new Map(reviews.map((r) => [r.id, r]));
    const byItem = new Map(
        reviews.map((r) => [`${r.reviewableType}:${r.reviewableId}`, r]),
    );

    for (const {
        note,
        reviewId,
        reviewableType,
        reviewableId,
        ...f
    } of parsed) {
        const name = f.name || `note ${note.noteId}`;
        const item = `${reviewableType}:${reviewableId}`;
        const review = byId.get(reviewId);
        if (
            review &&
            `${review.reviewableType}:${review.reviewableId}` === item
        ) {
            check.found++;
            continue;
        }
        const replacement = byItem.get(item);
        if (replacement) {
            check.recoveries.push({
                noteId: note.noteId,
                name,
                oldReviewId: reviewId,
                newReviewId: replacement.id,
            });
        } else {
            check.missing.push({ noteId: note.noteId, name });
        }
    }

    if (check.found === 0 && check.recoveries.length === 0) {
        check.warnings.push(
            "None of the stubs match a review in the Bunpro account you're signed in to. They were probably made on another account.",
        );
    } else if (check.missing.length > 0) {
        check.warnings.push(
            `${check.missing.length === 1 ? "1 stub has" : `${check.missing.length} stubs have`} no review in this account (removed from reviews on Bunpro?). They stay in Anki but won't be bridged.`,
        );
    }
}

/** Applies the recoveries, then returns the link to store. */
export async function link(check: LinkCheck): Promise<AnkiLink> {
    if (check.problems.length > 0 || !check.noteType) {
        throw new AnkiError("This deck can't be linked.");
    }
    for (const r of check.recoveries) {
        await anki("updateNoteFields", {
            note: { id: r.noteId, fields: { ReviewId: String(r.newReviewId) } },
        });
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
