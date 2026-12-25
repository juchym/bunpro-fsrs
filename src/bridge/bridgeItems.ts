/**
 * Bridging and unbridging, as the panels do them. Stubs are made under the
 * forwarding lock: until it's scheduled a new stub is a new card, which a sync
 * would take for one reset in Anki. Failures, and a deck's result, also go to
 * the Log, as the page may be left before the panel shows them.
 */
import type { AnkiLink, ItemStats } from "@/storage";
import {
    type AnkiDay,
    ankiDayOrNull,
    type BulkResult,
    bridgedItems,
    cardStatsOf,
    createStub,
    createStubs,
    deleteStubs,
    type MadeStub,
    readNoteStubs,
    type Stub,
    type StubEntry,
    type StubNote,
} from "@/anki/stubs";
import { fetchRecordsFor, itemKey, type ReviewFound } from "@/bunpro/items";
import { notify } from "@/ui/notice";
import { chunks, messageOf, plural } from "@/util";

import {
    bridgedEntry,
    deckBridgedEntry,
    deckUnbridgedEntry,
    itemStats,
    notBridgedEntry,
    notUnbridgedEntry,
    unbridgedEntry,
} from "./entries";
import { underLock } from "./forward";

/** Stubs made each time the lock is taken, so a big deck doesn't hold up answers and syncs. */
const BULK_BATCH = 50;

/** Runs `task`; a failure goes to the Log, worded by `failed`, and is passed on. */
async function logFailure<T>(
    failed: (reason: string) => string,
    stats: () => ItemStats[],
    task: () => Promise<T>,
): Promise<T> {
    try {
        return await task();
    } catch (error) {
        notify("error", failed(messageOf(error)), { stats: stats() });
        throw error;
    }
}

/** The statistics of new stubs: there was no card before. */
const madeStats = (made: MadeStub[], today: AnkiDay | null): ItemStats[] =>
    made.flatMap(({ review, card }) =>
        itemStats(
            review.item,
            review.id,
            { before: review },
            { before: null, after: cardStatsOf(card, today) },
        ),
    );

/** Creates one item's stub; throws if it already has one or it fails. */
export const bridgeItem = (link: AnkiLink, entry: StubEntry): Promise<void> => {
    const { item, review } = entry;
    return logFailure(
        (reason) => notBridgedEntry(item.title, reason),
        () => itemStats(item, review.id, { before: review }, { before: null }),
        async () => {
            const made = await underLock(() => createStub(link, entry));
            const today = await ankiDayOrNull();
            for (const { card } of made) {
                const stats = cardStatsOf(card, today);
                notify(
                    "ok",
                    bridgedEntry(item.title, review.streak, stats, today),
                    { stats: madeStats(made, today) },
                );
            }
        },
    );
};

/** Creates the stubs of the batch's items that still have none: the deck may have been read long ago. */
async function createMissing(link: AnkiLink, batch: StubEntry[]) {
    const bridged = await bridgedItems(link);
    const missing = batch.filter(({ item }) => !bridged.has(itemKey(item)));
    const result: BulkResult =
        missing.length > 0
            ? await createStubs(link, missing)
            : { created: 0, made: [], failed: [] };
    return { ...result, skipped: batch.length - missing.length };
}

/** Creates a deck's stubs, BULK_BATCH at a time; what to say about it. */
export async function bridgeDeck(
    link: AnkiLink,
    title: string,
    entries: StubEntry[],
    onProgress: (done: number, total: number) => void,
): Promise<{ text: string; failed: BulkResult["failed"] }> {
    let created = 0;
    let skipped = 0;
    const made: MadeStub[] = [];
    const failed: BulkResult["failed"] = [];
    /** For the deck's entry, also if it stopped partway. */
    const stats = async () =>
        made.length > 0 ? madeStats(made, await ankiDayOrNull()) : [];
    try {
        for (const [n, batch] of chunks(entries, BULK_BATCH).entries()) {
            onProgress(n * BULK_BATCH, entries.length);
            const result = await underLock(() => createMissing(link, batch));
            created += result.created;
            skipped += result.skipped;
            made.push(...result.made);
            failed.push(...result.failed);
            for (const { title, reason, review } of result.failed)
                notify("warn", notBridgedEntry(title, reason), {
                    stats: itemStats(
                        review.item,
                        review.id,
                        { before: review },
                        { before: null },
                    ),
                });
        }
    } catch (error) {
        notify(
            "error",
            `${title}: bridging stopped after ${plural(created, "item")}: ${messageOf(error)}`,
            { stats: await stats() },
        );
        throw error;
    }
    onProgress(entries.length, entries.length);

    let text = `Bridged ${plural(created, "item")}.`;
    if (skipped > 0)
        text += ` ${skipped} ${skipped === 1 ? "was" : "were"} already bridged.`;
    notify("ok", deckBridgedEntry(title, created, skipped), {
        stats: await stats(),
    });
    return { text, failed };
}

/**
 * What the Log keeps of stubs about to be deleted: Bunpro's state and the
 * card, each null if it can't be read, which doesn't stop the unbridging.
 */
async function readBeforeDelete(stubs: StubNote[]) {
    const named = stubs.flatMap(({ item, ...stub }) =>
        item ? [{ ...stub, item }] : [],
    );
    const unread = (error: unknown): never[] => {
        console.warn("[bunpro-fsrs] couldn't read what is unbridged", error);
        return [];
    };
    const [cards, records] = await Promise.all([
        readNoteStubs(named.map((s) => s.noteId)).catch<Stub[]>(unread),
        fetchRecordsFor(named.map((s) => s.item)).catch<ReviewFound[]>(unread),
    ]);
    const today = cards.length > 0 ? await ankiDayOrNull() : null;
    const cardOf = new Map(cards.map((c) => [c.noteId, c]));
    const reviewOf = new Map(
        records.map(({ review }) => [itemKey(review.item), review]),
    );
    return {
        today,
        items: named.map(({ item, reviewId, noteId }) => {
            const card = cardOf.get(noteId);
            return {
                item,
                reviewId,
                review: reviewOf.get(itemKey(item)) ?? null,
                card: card ? cardStatsOf(card, today) : null,
            };
        }),
    };
}

/** Deletes the stubs; returns what they were and their entry's statistics. */
async function deleteLogged(title: string, stubs: StubNote[]) {
    const { today, items } = await readBeforeDelete(stubs);
    /** `gone`: the cards were deleted, so there is none after. */
    const stats = (gone: boolean) =>
        items.flatMap(({ item, reviewId, review, card }) =>
            itemStats(
                item,
                reviewId,
                { before: review },
                gone ? { before: card, after: null } : { before: card },
            ),
        );
    await logFailure(
        (reason) => notUnbridgedEntry(title, reason),
        () => stats(false),
        () => deleteStubs(stubs),
    );
    return { today, items, stats: stats(true) };
}

/** Deletes the stubs of a deck, named by `title`. */
export async function unbridge(
    title: string,
    stubs: StubNote[],
): Promise<void> {
    const { stats } = await deleteLogged(title, stubs);
    notify("ok", deckUnbridgedEntry(title, stubs.length), { stats });
}

/** Deletes one item's stub, at the user's request. */
export async function unbridgeItem(
    title: string,
    stub: StubNote,
): Promise<void> {
    const { today, items, stats } = await deleteLogged(title, [stub]);
    const [was] = items;
    const stage = was?.review?.streak ?? null;
    notify("ok", unbridgedEntry(title, stage, was?.card ?? null, today), {
        stats,
    });
}
