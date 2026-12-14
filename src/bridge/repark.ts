/**
 * Re-parking: move the Bunpro item to the lowest stage whose next review,
 * counted from now, isn't before Anki wants it: the start of Anki's day on the
 * due date ("Next day starts at", e.g. 4 AM), or a learning step's time.
 * Bunpro may round the time down (to its 3 AM with daily Review Queueing
 * Timing, which on the due date is too early for a 4 AM rollover), so the date
 * Bunpro gives is read back and the stage raised while it's early.
 * Capped at PARK_MAX_STAGE (an interval past 176 d is parked again shortly
 * before Bunpro brings it back). Syncing makes it due on Bunpro when the stub
 * comes due.
 */
import { cardState } from "@/anki/stubs";
import { intervalModifier } from "@/bunpro/account";
import {
    fetchReviewsFor,
    type ItemRef,
    type ReviewState,
} from "@/bunpro/items";
import { PARK_MAX_STAGE, STAGE_SECONDS } from "@/bunpro/stages";
import { setStreak } from "@/bunpro/streak";
import { notify } from "@/ui/notice";

/**
 * Lowest stage whose interval (times the SRS interval modifier) is at least
 * `seconds`, up to PARK_MAX_STAGE.
 */
function stageForSeconds(seconds: number, modifier: number): number {
    const stage = STAGE_SECONDS.findIndex(
        (s, i) => i > 0 && s * modifier >= seconds,
    );
    return stage === -1 ? PARK_MAX_STAGE : Math.min(stage, PARK_MAX_STAGE);
}

interface Reparked {
    stage: number;
    nextReview: string | null;
}

export async function repark(
    item: ItemRef,
    reviewId: number,
    /** When Anki wants it (cardState's wantedAt). */
    wanted: number,
): Promise<Reparked> {
    const [current, modifier] = await Promise.all([
        reviewOf(item, reviewId),
        intervalModifier(item.type),
    ]);
    let stage = stageForSeconds((wanted - Date.now()) / 1000, modifier);
    const early = (next: string) => Date.parse(next) < wanted;

    // Only a raise sets next_review from now; drop below first if needed.
    if (current.streak >= stage) await setStreak(reviewId, stage - 1);
    await setStreak(reviewId, stage);
    let after = await reviewOf(item, reviewId);

    // Bunpro rounds down; if that lands before Anki wants it, go one higher.
    while (
        stage < PARK_MAX_STAGE &&
        after.nextReview !== null &&
        early(after.nextReview)
    ) {
        stage++;
        await setStreak(reviewId, stage);
        after = await reviewOf(item, reviewId);
    }
    return { stage: after.streak, nextReview: after.nextReview };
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
export const formatDay = (iso: string) => {
    const at = new Date(iso);
    return at.getTime() - Date.now() < 2 * 86_400_000
        ? at.toLocaleString(undefined, {
              dateStyle: "medium",
              timeStyle: "short",
          })
        : at.toLocaleDateString(undefined, { dateStyle: "medium" });
};

/**
 * After an answer to a stub: read when Anki next wants it and, after a correct
 * answer, re-park the Bunpro item to match (a review day, or the time of a
 * (re)learning step). After a miss the item is in Bunpro's wrap-up: leave it
 * alone, whatever Anki did. Decided from the Bunpro answer, not the card's
 * state, so any preset works (steps, retention, parameters are the user's).
 * Returns the notice text after the item name, e.g.
 * "Good → review, 3 d · Bunpro stage 5, next Dec 15, 2026".
 */
export async function followAnki(
    stub: { name: string; cardId: number; item: ItemRef | null },
    reviewId: number,
    label: string,
    correct: boolean,
): Promise<string> {
    const { type, interval, wantedAt } = await cardState(stub.cardId);
    let bunpro = "";
    if (correct && wantedAt !== null && stub.item) {
        try {
            const parked = await repark(stub.item, reviewId, wantedAt);
            bunpro = ` · Bunpro stage ${parked.stage}${parked.nextReview ? `, next ${formatDay(parked.nextReview)}` : ""}`;
        } catch (error) {
            notify(
                "warn",
                `${stub.name}: couldn't move it on Bunpro: ${String(error)}`,
            );
        }
    }
    const when =
        type === "review"
            ? `, ${interval} d`
            : wantedAt !== null
              ? `, next step ${formatTime(wantedAt)}`
              : "";
    return `${label} → ${type}${when}${bunpro}`;
}
