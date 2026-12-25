/**
 * The queue's storage: waiting answers, send markers and in-flight markers, in the IndexedDB of
 * the page's origin. Tampermonkey's storage keeps a copy per tab, which can
 * lag behind another tab's writes (measured in Zen: always at first after a
 * Web Lock handoff); IndexedDB has no such copy, and each tab's transactions
 * see the others' at once. Values are validated by storage.ts, not here.
 */
import { database } from "@/idb";
import { messageOf } from "@/util";

const DB_NAME = "bunpro-fsrs";
const DB_VERSION = 1;

/**
 * `answers` is keyed by answerKey, `sending` by the stub's card ID, `inflight`
 * by the token of the answer request it marks.
 */
export type Store = "answers" | "sending" | "inflight";
const STORES: readonly Store[] = ["answers", "sending", "inflight"];

/** IndexedDB isn't usable here (blocked, refused in private modes, full). */
export class QueueStorageError extends Error {
    constructor(cause: unknown) {
        super(
            `Can't store answers in this browser's storage (IndexedDB): ${messageOf(cause)}`,
            { cause },
        );
    }
}

const run = database(DB_NAME, DB_VERSION, (db) => {
    for (const store of STORES) db.createObjectStore(store);
});

/** A transaction of its own on `stores` (see `database`). */
async function transactOn<T>(
    stores: readonly Store[],
    mode: IDBTransactionMode,
    act: (transaction: IDBTransaction) => () => T,
): Promise<T> {
    try {
        return await run(stores, mode, act);
    } catch (error) {
        throw new QueueStorageError(error);
    }
}

/** `transactOn` for one store. */
const transact = <T>(
    store: Store,
    mode: IDBTransactionMode,
    act: (objects: IDBObjectStore) => () => T,
): Promise<T> =>
    transactOn([store], mode, (transaction) =>
        act(transaction.objectStore(store)),
    );

export const putEntry = (
    store: Store,
    key: IDBValidKey,
    value: unknown,
): Promise<void> =>
    transact(store, "readwrite", (objects) => {
        objects.put(value, key);
        return () => undefined;
    });

/**
 * Puts the entries and deletes the key in one transaction, so no reader sees
 * one without the other.
 */
export const putAndDelete = (
    puts: readonly { store: Store; key: IDBValidKey; value: unknown }[],
    gone: { store: Store; key: IDBValidKey },
): Promise<void> =>
    transactOn(
        [...new Set([...puts.map((put) => put.store), gone.store])],
        "readwrite",
        (transaction) => {
            for (const { store, key, value } of puts)
                transaction.objectStore(store).put(value, key);
            transaction.objectStore(gone.store).delete(gone.key);
            return () => undefined;
        },
    );

/** The value under `key`, or undefined. */
export const getEntry = (store: Store, key: IDBValidKey): Promise<unknown> =>
    transact<unknown>(store, "readonly", (objects) => {
        const request = objects.get(key);
        return () => {
            const value: unknown = request.result;
            return value;
        };
    });

/** Every entry as [key, value], in key order. */
export const allEntries = (store: Store): Promise<[IDBValidKey, unknown][]> =>
    transact(store, "readonly", (objects) => {
        const keys = objects.getAllKeys();
        const values = objects.getAll();
        return () =>
            keys.result.map((key, i): [IDBValidKey, unknown] => [
                key,
                values.result[i],
            ]);
    });

export const deleteEntries = (
    store: Store,
    keys: readonly IDBValidKey[],
): Promise<void> =>
    transact(store, "readwrite", (objects) => {
        for (const key of keys) objects.delete(key);
        return () => undefined;
    });

export const clearStore = (store: Store): Promise<void> =>
    transact(store, "readwrite", (objects) => {
        objects.clear();
        return () => undefined;
    });
