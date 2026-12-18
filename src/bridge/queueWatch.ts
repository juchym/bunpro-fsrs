/**
 * Watching Bunpro's review queue, so what Bunpro has due and what Anki has due
 * are compared every minute. A quick check only asks Bunpro about stubs due in
 * Anki, so it can't see an item that is due on Bunpro but not in Anki: one
 * changed elsewhere (reset, mastered, a stage set, or added again), or one that
 * Bunpro releases before Anki wants it (3 AM with daily timing, before Anki's
 * 4 AM). The items in the queue whose time has come and whose stubs Anki
 * doesn't have due are checked like a change made on Bunpro's page.
 *
 * Bunpro answers 304 while the queue is unchanged, and it doesn't change as an
 * item comes due with time. So the queue is kept with its ETag (readReviewQueue)
 * and the due items are taken from the kept copy by the clock, in every quick
 * check, without asking Bunpro again. The copy is read again once a minute, and
 * at once when we know the queue changed (queueChanged in storage.ts: the
 * script moved an item, the page did, or an answer was given here), so the same
 * items aren't checked again from a stale copy. Items that stay due on Bunpro
 * by design (mid wrap-up) change nothing, and cost no extra read.
 *
 * The queue lists 500 items at most; any due beyond that are left to the hourly
 * full check, which looks at everything.
 */
import { idleReviewIds } from "@/anki/stubs";
import { readReviewQueue, type QueueEntry } from "@/bunpro/queue";
import { isReviewableType } from "@/bunpro/reviews";
import type { ItemRef } from "@/bunpro/items";
import { type AnkiLink, lastQueueReadAt, queueCache } from "@/storage";
import { messageOf } from "@/util";

/**
 * A little under the minute between checks, so tabs whose timers drift apart
 * still read the queue once a minute altogether, and a tab doesn't skip it
 * for being a few seconds early.
 */
const READ_EVERY_MS = 50 * 1000;

/** The last problem reported, so a lasting one is reported once, not every minute. */
let reported: string | null = null;

function report(problem: string | null): void {
    if (problem !== null && problem !== reported)
        console.warn(`[bunpro-fsrs] ${problem}`);
    reported = problem;
}

/**
 * Reads the queue if no tab did in the last minute, then has `check` run the
 * stubs of the items due on Bunpro by the kept copy that Anki doesn't have due.
 * A queue that can't be read (Bunpro down, the route gone, a format we don't
 * know) is reported once, and the kept copy is used: the hourly full check is
 * the backstop. Nothing else is remembered, so a `check` that fails (Anki not
 * running) is tried again by the next quick check.
 */
export async function watchQueue(
    link: AnkiLink,
    now: number,
    check: (reviewIds: number[]) => Promise<void>,
): Promise<void> {
    let entries = queueCache.load().entries;
    if (now - lastQueueReadAt.load() >= READ_EVERY_MS) {
        lastQueueReadAt.save(now);
        try {
            entries = await readReviewQueue();
            report(null);
        } catch (error) {
            report(`couldn't read Bunpro's review queue: ${messageOf(error)}`);
        }
    }
    const only = await idleReviewIds(link, dueItems(entries, now));
    if (only.length === 0) return;
    await check(only);
}

const dueItems = (entries: QueueEntry[], now: number): ItemRef[] =>
    entries.flatMap(({ type, id, nextReview }) =>
        nextReview <= now && isReviewableType(type) ? [{ type, id }] : [],
    );
