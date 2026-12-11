/**
 * Setup, path 2 ("Link existing"): the user picks a deck, the script checks it
 * holds bridge stubs for the signed-in Bunpro account, and links it.
 */
import { anki, AnkiError } from "./connect";
import { checkAccess } from "./setup";
import { STUB_FIELDS } from "./stub";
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
    if (noteIds.length === 0) {
        check.problems.push(
            `Deck "${deck.name}" is empty. Use "Create new" to set it up instead.`,
        );
        return check;
    }
    const notes = await anki<NoteInfo[]>("notesInfo", { notes: noteIds });
    const byType = new Map<string, NoteInfo[]>();
    for (const note of notes) {
        const list = byType.get(note.modelName) ?? [];
        list.push(note);
        byType.set(note.modelName, list);
    }
    const stubTypes = [...byType].filter(([, list]) =>
        isStubType(Object.keys(list[0].fields)),
    );
    if (stubTypes.length === 0) {
        check.problems.push(
            `Deck "${deck.name}" has no stub notes (notes with the fields ${STUB_FIELDS.join(", ")}).`,
        );
        return check;
    }
    if (stubTypes.length > 1) {
        check.problems.push(
            `Deck "${deck.name}" has stubs of ${stubTypes.length} note types (${stubTypes
                .map(([name]) => name)
                .join(", ")}). Move or convert them so only one is left.`,
        );
        return check;
    }
    const [noteTypeName, stubs] = stubTypes[0];
    const noteTypes = await anki<Record<string, number>>("modelNamesAndIds");
    check.noteType = { name: noteTypeName, id: noteTypes[noteTypeName] };
    check.stubCount = stubs.length;
    const others = notes.length - stubs.length;
    if (others > 0) {
        check.warnings.push(
            `The deck also has ${others} other note${others === 1 ? "" : "s"}. The bridge ignores them, but they use the same preset as the stubs.`,
        );
    }

    // 2. Account: every stub's ReviewId among the signed-in user's reviews.
    await checkAccount(stubs, check);

    // 3. FSRS: checked by checkAccess above. The preset is the user's (steps,
    // retention, parameters): the bridge follows whatever Anki schedules.

    // 5. Bunpro's Master+ (a note only; reading it may fail harmlessly).
    const masterPlus = await masterPlusWarning().catch(() => null);
    if (masterPlus) check.warnings.push(masterPlus);
    return check;
}

async function checkAccount(stubs: NoteInfo[], check: LinkCheck) {
    const field = (note: NoteInfo, name: string) =>
        note.fields[name]?.value.trim() ?? "";
    // Only the stubs' own items: one small request per 100 stubs.
    const items: { type: ReviewableType; id: number }[] = [];
    for (const note of stubs) {
        const type = field(note, "ReviewableType");
        const id = Number(field(note, "ReviewableId"));
        if (isReviewableType(type) && Number.isInteger(id))
            items.push({ type, id });
    }
    const reviews = await fetchReviewsFor(items);
    const byId = new Map(reviews.map((r) => [r.id, r]));
    const byItem = new Map(
        reviews.map((r) => [`${r.reviewableType}:${r.reviewableId}`, r]),
    );

    for (const note of stubs) {
        const name = field(note, "Name") || `note ${note.noteId}`;
        const reviewId = Number(field(note, "ReviewId"));
        const item = `${field(note, "ReviewableType")}:${Number(field(note, "ReviewableId"))}`;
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
    };
}
