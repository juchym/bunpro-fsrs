/**
 * Re-parking: move the Bunpro item to the stage that reflects Anki's interval,
 * but never below the lowest stage whose next review, counted from now, isn't
 * before Anki wants it: the start of Anki's day on the due date ("Next day
 * starts at", e.g. 4 AM). So Bunpro never shows it before Anki, its stage
 * says how well it's known, and, if the bridge stops, Bunpro's own schedule is
 * close to Anki's, a bit sooner. Bunpro's next review then usually falls after
 * Anki's date; syncing lowers it one stage on Anki's due day, which makes it
 * due at once. A card in an (re)learning step has no interval to follow: it
 * goes to the lowest stage reaching the step's time.
 * Bunpro may round the time down (to its 3 AM with daily Review Queueing
 * Timing, which on the due date is too early for a 4 AM rollover), so the date
 * Bunpro gives is read back and the stage raised while it's early.
 * Capped at PARK_MAX_STAGE (an interval past 176 d is parked again shortly
 * before Bunpro brings it back).
 */
import { cardState } from "@/anki/stubs";
import { intervalModifier } from "@/bunpro/account";
import {
    fetchReviewsFor,
    type ItemRef,
    type ReviewState,
} from "@/bunpro/items";
import {
    PARK_MAX_STAGE,
    STAGE_SECONDS,
    stageForInterval,
} from "@/bunpro/stages";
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

/** Returns the stage the item ended up at. */
export async function repark(
    item: ItemRef,
    reviewId: number,
    /** When Anki wants it (cardState's wantedAt). */
    wanted: number,
    /** Anki's interval in days if the card is a review card; null for a (re)learning step. */
    interval: number | null,
): Promise<number> {
    const [current, modifier] = await Promise.all([
        reviewOf(item, reviewId),
        intervalModifier(item.type),
    ]);
    const reaching = stageForSeconds((wanted - Date.now()) / 1000, modifier);
    let stage =
        interval === null
            ? reaching
            : Math.max(reaching, stageForInterval(interval, modifier));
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
    return after.streak;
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
 * After an answer to a stub: read when Anki next wants it and, after a correct
 * answer, re-park the Bunpro item to match (near the interval of a review
 * card, or the time of a (re)learning step). After a miss the item is in Bunpro's wrap-up: leave it
 * alone, whatever Anki did. Decided from the Bunpro answer, not the card's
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
    const { type, interval, wantedAt } = state;
    let bunpro = "";
    if (correct && wantedAt !== null && stub.item) {
        try {
            const stage = await repark(
                stub.item,
                reviewId,
                wantedAt,
                type === "review" ? interval : null,
            );
            bunpro = ` · Bunpro stage ${stage}`;
        } catch (error) {
            notify(
                "warn",
                `${stub.name}: couldn't move it on Bunpro: ${String(error)}`,
                { repeat: true },
            );
        }
    }
    return `${label} → ${describeState(state)}${bunpro}`;
}
