/**
 * What the status indicator shows (ui/Indicator.tsx), gathered from the parts
 * that know it: syncing and flushing, AnkiConnect, and the notices on the page.
 * Per tab; nothing is stored.
 */

export interface Status {
    /** A sync or flush is running, or ran a moment ago (see MIN_SYNCING_MS). */
    syncing: boolean;
    /** The last AnkiConnect request didn't reach it. */
    ankiUnreachable: boolean;
    /** Notices shown now, by kind. */
    errors: number;
    warnings: number;
    /** When Anki last took a sync or an answer in this tab. */
    syncedAt: number | null;
}

/** So a quick sync shows as syncing long enough to be seen. */
const MIN_SYNCING_MS = 500;

let running = 0;
let holding = false;
let holdTimer: ReturnType<typeof setTimeout> | undefined;
let status: Status = {
    syncing: false,
    ankiUnreachable: false,
    errors: 0,
    warnings: 0,
    syncedAt: null,
};
const listeners = new Set<() => void>();

export const getStatus = (): Status => status;

/** Calls `listener` whenever the status changes; returns the unsubscribe. */
export function onStatusChange(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

function update(change: Partial<Status>): void {
    status = { ...status, ...change };
    for (const listener of listeners) listener();
}

/** Runs `task`, which counts as syncing (nested and overlapping tasks too). */
export async function tracked<T>(task: () => Promise<T>): Promise<T> {
    running++;
    holding = true;
    clearTimeout(holdTimer);
    holdTimer = setTimeout(() => {
        holding = false;
        update({ syncing: running > 0 });
    }, MIN_SYNCING_MS);
    update({ syncing: true });
    try {
        return await task();
    } finally {
        running--;
        update({ syncing: running > 0 || holding });
    }
}

/** AnkiConnect answered (`true`) or couldn't be reached (`false`). */
export function setAnkiReachable(reachable: boolean): void {
    if (status.ankiUnreachable === !reachable) return;
    update({ ankiUnreachable: !reachable });
}

export const markSynced = (): void => update({ syncedAt: Date.now() });

export const setNoticeCounts = (errors: number, warnings: number): void =>
    update({ errors, warnings });
