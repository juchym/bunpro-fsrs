/**
 * Answers on their way to Bunpro. The page hook (bunpro/answers.ts) reports an
 * answer only after Bunpro's reply, and Bunpro has counted it by then; a sync
 * reading Bunpro in between would take the answer for one given elsewhere.
 * So the hook announces each answer request first, and this marks it in the
 * queue's storage before the request goes out. The answer's own save removes
 * the marker (forward.ts); a request that failed removes it here.
 *
 * A marker belongs to a tab. Each page load holds a Web Lock named for its tab
 * for as long as the page lives: a marker whose lock isn't held was left by a
 * closed tab, and counts for nothing.
 */
import {
    deleteInflight,
    loadInflight,
    loadLink,
    saveInflight,
} from "@/storage";

const TAB = crypto.randomUUID();
const lockName = (tab: string) => `bunpro-fsrs-tab-${tab}`;

let tabLock: Promise<boolean> | null = null;

/** Holds this tab's lock, once; false where the browser has no Web Locks. */
function holdTabLock(): Promise<boolean> {
    tabLock ??= new Promise<boolean>((resolve) => {
        if (!("locks" in navigator)) {
            resolve(false);
            return;
        }
        navigator.locks
            .request(lockName(TAB), () => {
                resolve(true);
                // Never ends: the lock goes with the page.
                return new Promise<never>(() => undefined);
            })
            .catch((error: unknown) => {
                console.warn("[bunpro-fsrs] no Web Lock for this tab", error);
                resolve(false);
            });
    });
    return tabLock;
}

/**
 * Marks the answer request as in flight. Resolves once marked; with no link
 * (nothing to protect) or no Web Locks (no telling live tabs from dead) it
 * resolves without a marker, and the answer is treated as before.
 */
export async function markInflight(
    token: string,
    reviewId: number,
): Promise<void> {
    if (!loadLink() || !(await holdTabLock())) return;
    await saveInflight({ token, reviewId, tab: TAB, at: Date.now() });
}

/** The request failed: nothing was answered, so nothing is in flight. */
export const endInflight = (token: string): Promise<void> =>
    deleteInflight([token]);

/**
 * Whether a live tab has an answer request for the review in flight. Markers
 * of tabs that are gone are deleted on the way.
 */
export async function isInflight(reviewId: number): Promise<boolean> {
    const markers = await loadInflight();
    if (markers.length === 0) return false;
    const live = await liveTabs();
    const gone = markers.filter((m) => !live.has(m.tab));
    if (gone.length > 0) await deleteInflight(gone.map((m) => m.token));
    return markers.some((m) => m.reviewId === reviewId && live.has(m.tab));
}

/** The tabs whose lock is held. */
async function liveTabs(): Promise<Set<string>> {
    if (!("locks" in navigator)) return new Set();
    const { held = [] } = await navigator.locks.query();
    const prefix = lockName("");
    return new Set(
        held.flatMap(({ name }) =>
            name?.startsWith(prefix) ? [name.slice(prefix.length)] : [],
        ),
    );
}
