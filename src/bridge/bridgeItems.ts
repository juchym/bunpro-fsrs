/**
 * Bridging and unbridging, as the panels do them. Stubs are made under the
 * forwarding lock: until it's scheduled a new stub is a new card, which a sync
 * would take for one reset in Anki. Failures, and a deck's result, also go to
 * the Log, as the page may be left before the panel shows them.
 */
import type { AnkiLink } from "@/storage";
import {
    type BulkResult,
    bridgedItems,
    createStub,
    createStubs,
    deleteStubs,
    type StubEntry,
    type StubNote,
} from "@/anki/stubs";
import { itemKey } from "@/bunpro/items";
import { notify } from "@/ui/notice";
import { chunks, listed, messageOf, plural } from "@/util";

import { underLock } from "./forward";

/** Stubs made each time the lock is taken, so a big deck doesn't hold up answers and syncs. */
const BULK_BATCH = 50;

/** Runs `task`; a failure goes to the Log as `what` failed, and is passed on. */
async function logFailure<T>(what: string, task: () => Promise<T>): Promise<T> {
    try {
        return await task();
    } catch (error) {
        notify("error", `${what}: ${messageOf(error)}`);
        throw error;
    }
}

/** Creates one item's stub; throws if it already has one or it fails. */
export const bridgeItem = (link: AnkiLink, entry: StubEntry): Promise<void> =>
    logFailure(`${entry.item.title}: couldn't bridge it`, () =>
        underLock(() => createStub(link, entry)),
    );

/** Creates the stubs of the batch's items that still have none: the deck may have been read long ago. */
async function createMissing(link: AnkiLink, batch: StubEntry[]) {
    const bridged = await bridgedItems(link);
    const missing = batch.filter(({ item }) => !bridged.has(itemKey(item)));
    const result: BulkResult =
        missing.length > 0
            ? await createStubs(link, missing)
            : { created: 0, failed: [] };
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
    const failed: BulkResult["failed"] = [];
    try {
        for (const [n, batch] of chunks(entries, BULK_BATCH).entries()) {
            onProgress(n * BULK_BATCH, entries.length);
            const result = await underLock(() => createMissing(link, batch));
            created += result.created;
            skipped += result.skipped;
            failed.push(...result.failed);
        }
    } catch (error) {
        notify(
            "error",
            `${title}: bridging stopped after ${plural(created, "item")}: ${messageOf(error)}`,
        );
        throw error;
    }
    onProgress(entries.length, entries.length);

    let text = `Bridged ${plural(created, "item")}.`;
    if (skipped > 0)
        text += ` ${skipped} ${skipped === 1 ? "was" : "were"} already bridged.`;
    if (failed.length === 0) notify("ok", `${title}: ${text}`);
    else
        notify(
            "warn",
            listed(
                failed.map((f) => `${f.title} (${f.reason})`),
                ", ",
                (list) => `${title}: ${text} ${failed.length} failed: ${list}.`,
            ),
        );
    return { text, failed };
}

/** Deletes the stubs of an item or a deck, named by `title`. */
export const unbridge = (title: string, stubs: StubNote[]): Promise<void> =>
    logFailure(`${title}: couldn't unbridge it`, () => deleteStubs(stubs));
