/**
 * Re-parking: move the Bunpro item to the lowest stage whose interval reaches
 * Anki's due date, counted from now, so Bunpro doesn't show it before Anki
 * wants it; capped at PARK_MAX_STAGE (an interval past 176 d is parked again
 * when Bunpro brings it back). Syncing makes it due on Bunpro when the stub
 * comes due.
 */
import { type AnkiDue, cardState, daysBetween, localDate } from "@/anki/stubs";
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

/** Lowest stage whose interval is at least `days` days, up to PARK_MAX_STAGE. */
const stageFor = (days: number) => stageForSeconds(days * 86_400);

interface Reparked {
    stage: number;
    nextReview: string | null;
}

export async function repark(
    item: { type: ReviewableType; id: number },
    reviewId: number,
    due: AnkiDue,
    /** Anki's today, "YYYY-MM-DD". */
    ankiToday: string,
): Promise<Reparked> {
    const current = await reviewOf(item, reviewId);
    let stage =
        due.kind === "day"
            ? stageFor(daysBetween(ankiToday, due.date))
            : stageForSeconds((due.at - Date.now()) / 1000);
    // Bunpro's next review before Anki's: by calendar day, or by time for a step.
    const early = (next: string) =>
        due.kind === "day"
            ? localDate(Date.parse(next)) < due.date
            : Date.parse(next) < due.at;

    // Only a raise sets next_review from now; drop below first if needed.
    if (current.streak >= stage) await setStreak(reviewId, stage - 1);
    await setStreak(reviewId, stage);
    let after = await reviewOf(item, reviewId);

    // Bunpro floors to its review hour; if that lands before Anki's date, go one higher.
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
    const { type, interval, due, today } = await cardState(stub.cardId);
    let bunpro = "";
    if (correct && due && isReviewableType(stub.reviewableType)) {
        try {
            const parked = await repark(
                { type: stub.reviewableType, id: stub.reviewableId },
                reviewId,
                due,
                today,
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
