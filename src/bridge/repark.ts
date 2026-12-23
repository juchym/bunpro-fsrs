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
 */
import { cardState } from "@/anki/stubs";
import { strictIntervalModifier } from "@/bunpro/account";
import {
    fetchReviewsFor,
    type ItemRef,
    type ReviewState,
} from "@/bunpro/items";
import { stageForInterval } from "@/bunpro/stages";
import { setStreak } from "@/bunpro/streak";
import { stageRule } from "@/storage";
import { notify } from "@/ui/notice";

/** Bunpro schedules the review with its own FSRS: the script mustn't move it. */
export class BunproFsrsError extends Error {}

/** Sets the item's stage, writing only what's needed; returns the stage it ended up at. */
export async function repark(
    item: ItemRef,
    reviewId: number,
    stage: number,
): Promise<number> {
    const current = await reviewOf(item, reviewId);
    if (current.fsrs)
        throw new BunproFsrsError("Bunpro schedules it with its own FSRS.");
    const parked =
        current.nextReview !== null &&
        Date.parse(current.nextReview) > Date.now();
    if (current.streak === stage && parked) return stage;
    // Only a raise sets next_review from now; drop below first if needed.
    if (current.streak >= stage) await setStreak(reviewId, stage - 1);
    await setStreak(reviewId, stage);
    return stage;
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

const formatTime = (ms: number) =>
    new Date(ms).toLocaleTimeString(undefined, { timeStyle: "short" });

/** The date, with the time when it's under two days away (the 4 h to 1 d stages). */
export const formatDay = (ms: number) => {
    const at = new Date(ms);
    return at.getTime() - Date.now() < 2 * 86_400_000
        ? at.toLocaleString(undefined, {
              dateStyle: "medium",
              timeStyle: "short",
          })
        : at.toLocaleDateString(undefined, { dateStyle: "medium" });
};

/** What the card is: "review, 3 d", "relearning, next step 2:48 PM". */
function describeState(state: Awaited<ReturnType<typeof cardState>>): string {
    const { type, interval, wantedAt } = state;
    const when =
        type === "review"
            ? `, ${interval} d`
            : wantedAt !== null
              ? `, next step ${formatTime(wantedAt)}`
              : "";
    return `${type}${when}`;
}

/** An answer that doesn't move the Bunpro item: "Again → relearning, next step 2:48 PM". */
export async function describeAnswer(
    cardId: number,
    label: string,
): Promise<string> {
    return `${label} → ${describeState(await cardState(cardId))}`;
}

/**
 * After an answer to a stub: read the card and, after a correct answer to a
 * review card, re-park the Bunpro item to its interval's stage. A card in a
 * (re)learning step isn't moved (it's due in Anki when the step ends, and
 * the next sync makes it due on Bunpro too). After a miss the item is in
 * Bunpro's wrap-up: leave it alone, whatever Anki did. Decided from the Bunpro answer, not the card's
 * state, so any preset works (steps, retention, parameters are the user's).
 * Returns the notice text after the item name, e.g.
 * "Good → review, 3 d · Bunpro stage 5".
 */
export async function followAnki(
    stub: { name: string; cardId: number; item: ItemRef | null },
    reviewId: number,
    label: string,
    correct: boolean,
): Promise<string> {
    const state = await cardState(stub.cardId);
    const { type, interval } = state;
    let bunpro = "";
    if (correct && type === "review" && stub.item) {
        try {
            const stage = await repark(
                stub.item,
                reviewId,
                stageForInterval(
                    interval,
                    await strictIntervalModifier(stub.item.type),
                    stageRule.load(),
                ),
            );
            bunpro = ` · Bunpro stage ${stage}`;
        } catch (error) {
            // Not an error to tell here: the next check reports it, once.
            if (!(error instanceof BunproFsrsError))
                notify(
                    "error",
                    `${stub.name}: couldn't move it on Bunpro: ${String(error)}`,
                );
        }
    }
    return `${label} → ${describeState(state)}${bunpro}`;
}
