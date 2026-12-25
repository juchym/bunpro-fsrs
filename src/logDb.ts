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
        /** Up to `limit` entries, newest first. */
        newest: (limit: number): Promise<unknown[]> =>
            run("readonly", (objects) => {
                const found: unknown[] = [];
                const request = objects.openCursor(null, "prev");
                request.onsuccess = () => {
                    const cursor = request.result;
                    if (!cursor || found.length >= limit) return;
                    found.push(cursor.value);
                    cursor.continue();
                };
                return () => found;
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
