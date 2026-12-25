/**
 * The Log's storage: a database of its own. A new store in the queue's database
 * (queueDb.ts) would need a higher version of it, which tabs still running an
 * older script couldn't open: they would lose answers. Values are validated by
 * storage.ts, not here.
 */
import { database } from "@/idb";

const DB_NAME = "bunpro-fsrs-log";
const DB_VERSION = 1;
const STORE = "entries";
/** How many ids one read of a search covers. */
const BATCH = 500;

/** What a new database starts with, and what to do once that is written. */
export interface Seed {
    /** With their ids; later entries are numbered above them. */
    entries: readonly object[];
    written: () => void;
}

/** The entries, numbered in the order they are added. */
export function logDatabase(seed: () => Seed) {
    const transact = database(
        DB_NAME,
        DB_VERSION,
        (db) => {
            const objects = db.createObjectStore(STORE, {
                keyPath: "id",
                autoIncrement: true,
            });
            objects.createIndex("kind", ["kind", "id"]);
            // Part of the upgrade, so it happens once and whole.
            const { entries, written } = seed();
            for (const entry of entries) objects.put(entry);
            objects.transaction.oncomplete = written;
        },
        { reopenWhenClosed: true },
    );
    const run = <T>(
        mode: IDBTransactionMode,
        act: (objects: IDBObjectStore) => () => T,
    ): Promise<T> =>
        transact([STORE], mode, (transaction) =>
            act(transaction.objectStore(STORE)),
        );

    return {
        /** Adds the entry, and drops those `keep` or more ids before it. */
        add: (entry: object, keep: number): Promise<void> =>
            run("readwrite", (objects) => {
                const request = objects.add(entry);
                request.onsuccess = () =>
                    objects.delete(
                        IDBKeyRange.upperBound(Number(request.result) - keep),
                    );
                return () => undefined;
            }),
        /**
         * Up to `limit` of the entries `pick` returns (null: not one), newest
         * first. Read in batches, as Firefox's cursors are slow over
         * thousands of entries.
         */
        newest: <T>(
            limit: number,
            pick: (entry: unknown) => T | null,
        ): Promise<T[]> =>
            run("readonly", (objects) => {
                const found: T[] = [];
                const first = objects.getKey(IDBKeyRange.lowerBound(0));
                const last = objects.openKeyCursor(null, "prev");
                /** The batch ending at `top`, then those below it. */
                const read = (top: number) => {
                    const bottom = top - BATCH + 1;
                    const request = objects.getAll(
                        IDBKeyRange.bound(bottom, top),
                    );
                    request.onsuccess = () => {
                        const batch: unknown[] = request.result;
                        for (const entry of batch.reverse()) {
                            if (found.length >= limit) return;
                            const picked = pick(entry);
                            if (picked !== null) found.push(picked);
                        }
                        // Ids start high after a Clear: stop at the lowest.
                        if (bottom > Number(first.result)) read(bottom - 1);
                    };
                };
                // Requests finish in order, so `first` is read by now.
                last.onsuccess = () => {
                    if (last.result) read(Number(last.result.key));
                };
                return () => found;
            }),
        /** Every entry, oldest first. */
        all: (): Promise<unknown[]> =>
            run("readonly", (objects) => {
                const request = objects.getAll();
                return () => {
                    const entries: unknown[] = request.result;
                    return entries;
                };
            }),
        /** The entry `id`, or undefined. */
        get: (id: number): Promise<unknown> =>
            run<unknown>("readonly", (objects) => {
                const request = objects.get(id);
                return () => {
                    const entry: unknown = request.result;
                    return entry;
                };
            }),
        /** Writes what `change` makes of the entry `id`, if anything. */
        change: (
            id: number,
            change: (entry: unknown) => object | null,
        ): Promise<void> =>
            run("readwrite", (objects) => {
                const request = objects.get(id);
                request.onsuccess = () => {
                    const changed = change(request.result);
                    if (changed) objects.put(changed);
                };
                return () => undefined;
            }),
        clear: (): Promise<void> =>
            run("readwrite", (objects) => {
                objects.clear();
                return () => undefined;
            }),
        /** How many entries of each of `kinds` have an id above `id`, reading none. */
        countAbove: (id: number, kinds: readonly string[]): Promise<number[]> =>
            run("readonly", (objects) => {
                const requests = kinds.map((kind) =>
                    objects
                        .index("kind")
                        .count(
                            IDBKeyRange.bound(
                                [kind, id],
                                [kind, Infinity],
                                true,
                            ),
                        ),
                );
                return () => requests.map((request) => request.result);
            }),
    };
}
