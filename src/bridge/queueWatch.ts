/**
 * Watching Bunpro's review queue, so a change made on another device is
 * followed within a minute instead of at the hourly full check. A quick check
 * only asks Bunpro about stubs due in Anki, so it can't see an item that is due
 * on Bunpro but not in Anki (reset, mastered, a stage set, or added again
 * elsewhere). The queue says which items are due there; those with a stub that
 * Anki doesn't want yet are checked like a change made on Bunpro's page.
 *
 * The queue lists 500 items at most; any due beyond that are left to the hourly
 * full check, which looks at everything.
 *
 * Counting due items isn't enough: changes can cancel out (reset one item and
 * master another). Bunpro's ETag for the queue says whether anything in it
 * changed, which a count can't.
 */
import { idleReviewIds } from "@/anki/stubs";
import { readReviewQueue, type QueueEntry } from "@/bunpro/queue";
import { isReviewableType } from "@/bunpro/reviews";
import type { ItemRef } from "@/bunpro/items";
import { type AnkiLink, lastQueueReadAt, queueEtag } from "@/storage";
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
 * Reads the queue if no tab did in the last minute, and has `check` run the
 * stubs of what changed in it. Bunpro's ETag is kept only after `check` got
 * through, so a failed one (Anki not running) is tried again by the next read.
 * A queue that can't be read (Bunpro down, the route gone, a format we don't
 * know) is reported once and skipped: the quick check goes on, and the hourly
 * full check is the backstop.
 */
export async function watchQueue(
    link: AnkiLink,
    now: number,
    check: (reviewIds: number[]) => Promise<void>,
): Promise<void> {
    if (now - lastQueueReadAt.load() < READ_EVERY_MS) return;
    lastQueueReadAt.save(now);
    let read;
    try {
        read = await readReviewQueue();
    } catch (error) {
        report(`couldn't read Bunpro's review queue: ${messageOf(error)}`);
        return;
    }
    if (!read.changed) return;
    if (read.entries === null) {
        report("Bunpro's review queue has an unexpected format");
    } else {
        report(null);
        const only = await idleReviewIds(link, dueItems(read.entries, now));
        if (only.length > 0) await check(only);
    }
    queueEtag.save(read.etag);
}

const dueItems = (entries: QueueEntry[], now: number): ItemRef[] =>
    entries.flatMap(({ type, id, nextReview }) =>
        nextReview <= now && isReviewableType(type) ? [{ type, id }] : [],
    );
