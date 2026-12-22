/**
 * The one debug line of a sync check: without it, a check that changes nothing
 * leaves no trace, and a late move can't be told from a timer that didn't fire.
 */
import type { QueueSeen } from "./queueWatch";

export interface CheckFacts {
    trigger: string;
    /** "quick", "full" or "only N"; absent if it ended before deciding. */
    kind?: string;
    /** Why it didn't run to the end. */
    ended?: string;
    /** A quick check's look at Bunpro's queue. */
    queue?: QueueSeen;
    /** Anki's due cards, and the stubs looked at. */
    looked?: { due: number; cards: number };
}

export function checkLine(facts: CheckFacts): string {
    const { trigger, kind, ended, queue, looked } = facts;
    const seen = queue
        ? `; queue ${queue.source}, ${queue.idle} due on Bunpro not in Anki`
        : "";
    // Neither: something threw outside the sync itself.
    const outcome =
        ended ??
        (looked
            ? `${looked.due} due in Anki, ${looked.cards} looked at${seen}`
            : "failed");
    const name = kind ? `${trigger} ${kind}` : trigger;
    return `[bunpro-fsrs] check ${name}: ${outcome}`;
}
