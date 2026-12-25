/** A database in the IndexedDB of the page's origin (queueDb.ts, logDb.ts). */

interface Options {
    /** Open it anew after the browser closed it. */
    reopenWhenClosed?: boolean;
}

/**
 * The database `name`, opened once per page; a failed attempt is tried again
 * next time. `upgrade` creates its stores. Returns what runs a transaction on
 * them: `act` makes its requests and returns how to read the result, which is
 * given once the transaction has completed (written, for a write).
 */
export function database(
    name: string,
    version: number,
    upgrade: (db: IDBDatabase) => void,
    { reopenWhenClosed = false }: Options = {},
) {
    let opened: Promise<IDBDatabase> | null = null;

    const connect = (): Promise<IDBDatabase> =>
        new Promise((resolve, reject) => {
            // Throws at once where IndexedDB is missing or refused.
            const request = indexedDB.open(name, version);
            request.onupgradeneeded = () => upgrade(request.result);
            request.onsuccess = () => {
                const db = request.result;
                // Let a later version upgrade the database, as this one waited for none.
                db.onversionchange = () => {
                    db.close();
                    opened = null;
                };
                if (reopenWhenClosed)
                    db.onclose = () => {
                        opened = null;
                    };
                resolve(db);
            };
            request.onerror = () => reject(new Error(String(request.error)));
        });

    const open = (): Promise<IDBDatabase> => {
        opened ??= connect().catch((error: unknown) => {
            opened = null;
            throw error;
        });
        return opened;
    };

    return async <T>(
        stores: readonly string[],
        mode: IDBTransactionMode,
        act: (transaction: IDBTransaction) => () => T,
    ): Promise<T> => {
        const transaction = (await open()).transaction([...stores], mode);
        const result = act(transaction);
        return new Promise<T>((resolve, reject) => {
            transaction.oncomplete = () => resolve(result());
            // A failed request aborts the transaction, with its error.
            transaction.onabort = () =>
                reject(new Error(String(transaction.error)));
        });
    };
}
