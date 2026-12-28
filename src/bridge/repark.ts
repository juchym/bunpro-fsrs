/**
 * Re-parking: move the Bunpro item to the stage that reflects Anki's interval
 * (stageForInterval, with the user's modifier): under Later the lowest whose
 * interval is at least Anki's (or Master), erring late; under Earlier the
 * highest no longer than Anki's, erring early. Either way its stage says how
 * well it's known and, if the bridge stops, Bunpro's own schedule is close to
 * Anki's. The stage is set exactly: only a raise sets the next review from
 * now, so an item at the stage or above it (but due) is lowered one stage
 * first. A card in an (re)learning step has no interval to follow and isn't
 * moved.
 * Bunpro may round the date down (to its 3 AM with daily Review Queueing
 * Timing), so it can come a little before Anki's day starts; a sync lowers
 * the item on Anki's due day anyway.
 *
 * Every move gives the review's state before and after it, for the Log.
 */
import { blockedBy, type Stub } from "@/anki/stubs";
import { strictIntervalModifier } from "@/bunpro/account";
import {
    fetchRecordsFor,
    fetchReviewsFor,
    type ItemRef,
    type ReviewState,
} from "@/bunpro/items";
import { stageForInterval } from "@/bunpro/stages";
import { setStreak } from "@/bunpro/streak";
import { type CardStats, stageRule } from "@/storage";
import { notify } from "@/ui/notice";

import {
    failureEntry,
    itemStats,
    type Moved,
    moveEntry,
    moveStats,
} from "./entries";
import { MoveError } from "./events";

/** Bunpro schedules the review with its own FSRS: the script mustn't move it. */
export class BunproFsrsError extends Error {}

/**
 * The review after a change: as the change's reply has it, else read once.
 * Null if that fails too: the change was made, so it mustn't fail for this.
 */
export async function afterChange(
    reply: ReviewState | null,
    item: ItemRef,
    reviewId: number,
): Promise<ReviewState | null> {
    if (reply) return reply;
    try {
        const found = await fetchRecordsFor([item]);
        return found.find((f) => f.review.id === reviewId)?.review ?? null;
    } catch (error) {
        console.warn("[bunpro-fsrs] couldn't read the changed review", error);
        return null;
    }
}

/** Sets the item's stage to each of `stages` in turn, the last being the one wanted. */
export async function setStages(
    item: ItemRef,
    before: ReviewState,
    stages: readonly [number] | readonly [number, number],
): Promise<Moved> {
    const reviewId = before.id;
    const wanted = stages[1] ?? stages[0];
    let reply: ReviewState | null = null;
    const change = async (): Promise<Moved> => ({
        item,
        reviewId,
        before,
        after: await afterChange(reply, item, reviewId),
    });
    for (const [i, stage] of stages.entries()) {
        try {
            reply = await setStreak(reviewId, stage);
        } catch (error) {
            throw new MoveError(wanted, error, i > 0 ? await change() : null);
        }
    }
    return change();
}

/**
 * Sets the item's stage, writing only what's needed; null if nothing was. An
 * item parked at the stage is set again only if its next review is still
 * `replace`: one changed since it was read isn't forced.
 */
export async function repark(
    item: ItemRef,
    reviewId: number,
    stage: number,
    replace?: string | null,
): Promise<Moved | null> {
    const current = await reviewOf(item, reviewId).catch((error: unknown) => {
        throw new MoveError(stage, error, null);
    });
    if (current.fsrs)
        throw new BunproFsrsError("Bunpro schedules it with its own FSRS.");
    const parked =
        current.nextReview !== null &&
        Date.parse(current.nextReview) > Date.now();
    if (current.streak === stage && parked && current.nextReview !== replace)
        return null;
    // Only a raise sets next_review from now; drop below first if needed.
    return setStages(
        item,
        current,
        current.streak >= stage ? [stage - 1, stage] : [stage],
    );
}

async function reviewOf(item: ItemRef, reviewId: number): Promise<ReviewState> {
    const review = (await fetchReviewsFor([item])).at(0);
    if (!review || review.id !== reviewId) {
        throw new Error(
            `Bunpro has no review ${reviewId} for this item any more.`,
        );
    }
    return review;
}

/**
 * After an answer to a stub, the card read as `state`: after a correct answer
 * to a review card, re-park the Bunpro item to its interval's stage. A card in
 * a (re)learning step isn't moved (it's due in Anki when the step ends, and
 * the next sync makes it due on Bunpro too). After a miss the item is in
 * Bunpro's wrap-up: leave it alone, whatever Anki did. Decided from the Bunpro
 * answer, not the card's state, so any preset works (steps, retention,
 * parameters are the user's). `review` is Bunpro's state as the answer's entry
 * has it, kept if the move fails.
 */
export async function followAnki(
    stub: Pick<Stub, "name" | "item" | "queue">,
    reviewId: number,
    correct: boolean,
    state: CardStats | null,
    review: ReviewState | null,
): Promise<void> {
    if (!correct || state?.type !== "review" || !stub.item) return;
    const { interval } = state;
    try {
        const stage = stageForInterval(
            interval,
            await strictIntervalModifier(stub.item.type),
            stageRule.load(),
        );
        const change = await repark(stub.item, reviewId, stage);
        if (!change) return;
        const blocked = blockedBy(stub.queue);
        const why = { why: "park", stage, interval, blocked } as const;
        notify("ok", moveEntry(stub.name, change, why), {
            stats: moveStats(change, state),
        });
    } catch (error) {
        // Not an error to tell here: the next check reports it, once.
        if (error instanceof BunproFsrsError) return;
        const { text, change } = failureEntry(stub.name, error);
        notify("error", text, {
            stats: change
                ? moveStats(change, state)
                : itemStats(
                      stub.item,
                      reviewId,
                      { before: review },
                      { before: state },
                  ),
        });
    }
}
