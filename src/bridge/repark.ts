/**
 * Re-parking: move the Bunpro item to the lowest stage whose next review,
 * counted from now and floored to Bunpro's 3 AM, isn't before Anki wants it:
 * the start of Anki's day on the due date ("Next day starts at", e.g. 4 AM),
 * or a learning step's time. Bunpro's 3 AM on the due date is too early for a
 * 4 AM rollover, so that takes the next stage. Capped at PARK_MAX_STAGE (an
 * interval past 176 d is parked again shortly before Bunpro brings it back). Syncing
 * makes it due on Bunpro when the stub comes due.
 */
import { ankiDayStart, type AnkiDue, cardState } from "@/anki/stubs";
import { fetchReviewsFor, type ReviewState } from "@/bunpro/items";
import { isReviewableType, type ReviewableType } from "@/bunpro/reviews";
import { PARK_MAX_STAGE, STAGE_SECONDS } from "@/bunpro/stages";
import { setStreak } from "@/bunpro/streak";
import { notify } from "@/ui/notice";

/** Lowest stage whose interval is at least `seconds`, up to PARK_MAX_STAGE. */
function stageForSeconds(seconds: number): number {
    for (let stage = 1; stage < PARK_MAX_STAGE; stage++) {
        if (STAGE_SECONDS[stage] >= seconds) return stage;
    }
    return PARK_MAX_STAGE;
}

interface Reparked {
    stage: number;
    nextReview: string | null;
}

export async function repark(
    item: { type: ReviewableType; id: number },
    reviewId: number,
    due: AnkiDue,
): Promise<Reparked> {
    const current = await reviewOf(item, reviewId);
    const wanted = due.kind === "day" ? await ankiDayStart(due.date) : due.at;
    let stage = stageForSeconds((wanted - Date.now()) / 1000);
    const early = (next: string) => Date.parse(next) < wanted;

    // Only a raise sets next_review from now; drop below first if needed.
    if (current.streak >= stage) await setStreak(reviewId, stage - 1);
    await setStreak(reviewId, stage);
    let after = await reviewOf(item, reviewId);

    // Bunpro floors to its review hour; if that lands before Anki wants it, go one higher.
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

async function reviewOf(
    item: { type: ReviewableType; id: number },
    reviewId: number,
): Promise<ReviewState> {
    const [review] = await fetchReviewsFor([item]);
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
    stub: {
        name: string;
        cardId: number;
        reviewableType: string;
        reviewableId: number;
    },
    reviewId: number,
    label: string,
    correct: boolean,
): Promise<string> {
    const { type, interval, due } = await cardState(stub.cardId);
    let bunpro = "";
    if (correct && due && isReviewableType(stub.reviewableType)) {
        try {
            const parked = await repark(
                { type: stub.reviewableType, id: stub.reviewableId },
                reviewId,
                due,
            );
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
            : due?.kind === "time"
              ? `, next step ${formatTime(due.at)}`
              : "";
    return `${label} → ${type}${when}${bunpro}`;
}
