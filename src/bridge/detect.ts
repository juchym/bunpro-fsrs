/**
 * Detecting events (events.ts) for one stub: pure, no requests. Syncing
 * reads both sides, asks this what happened, and has handle.ts carry it out.
 */
import {
    type AnkiDay,
    type BridgeCounts,
    countsOf,
    dayStarts,
    type Stub,
} from "@/anki/stubs";
import type { ReviewState } from "@/bunpro/items";
import {
    MASTER_STAGE,
    nextReviewDates,
    stageForInterval,
    type StageRule,
} from "@/bunpro/stages";

import type { AddBack, Park, Problem, Step } from "./events";

export interface DetectInput {
    stub: Pick<
        Stub,
        | "name"
        | "noteId"
        | "reviewId"
        | "counts"
        | "newer"
        | "cardType"
        | "interval"
        | "due"
    >;
    /** Null if Bunpro has no record of the item. */
    review: ReviewState | null;
    /** The item was removed from reviews on Bunpro (it keeps a record). */
    removed: boolean;
    dueInAnki: boolean;
    /** Whether the stub's card has any review-log row (see cardsWithReviews). */
    hasHistory: boolean;
    now: number;
    /** The SRS interval modifier of the stub's item type. */
    modifier: number;
    /** The time zone of the Bunpro account. */
    timeZone: string;
    /** Which side of Anki's interval the parking stage errs on. */
    stageRule: StageRule;
    /**
     * A full check: also move an item due on both sides to its stage, and set a
     * stage again whose date is before Anki's.
     */
    correctDueStage: boolean;
    /** Anki's today; null if it can't be had. */
    ankiDay: AnkiDay | null;
}

/** What to do with the stub, in order. */
export type Plan = Problem | { kind: "steps"; steps: Step[] };

/** What the checks share: the input, and what's worked out from it once. */
interface Context {
    stub: DetectInput["stub"];
    review: ReviewState;
    dueInAnki: boolean;
    hasHistory: boolean;
    /** Bunpro's counts now. */
    counts: BridgeCounts;
    /** The counts the stub recorded; null if none, or for a replaced review. */
    known: BridgeCounts | null;
    countsDiffer: boolean;
    /** Bunpro's release time has come (`next_review <= now`). */
    dueOnBunpro: boolean;
    /** The stage invariant 6 wants (see stageForInterval). */
    parkStage: number;
    /** The same for a due item; null for a card with no interval to follow. */
    dueStage: number | null;
    correctDueStage: boolean;
}

/** Not an invariant: never overwrite what a newer version of this script wrote. */
function newerProblem(stub: DetectInput["stub"]): Problem | null {
    return stub.newer
        ? {
              kind: "problem",
              key: `${stub.reviewId}:newer`,
              reason: "its stub was written by a newer version of this script; update the script",
          }
        : null;
}

/** Not an invariant: Bunpro has no record of the item, so there is nothing to add back. */
function notFoundProblem(stub: DetectInput["stub"]): Problem {
    return {
        kind: "problem",
        key: `${stub.reviewId}:removed`,
        reason: "not found on Bunpro; unbridge it from its page",
    };
}

/**
 * Not an invariant: Bunpro schedules the review with its own FSRS, and we don't
 * know what setting a stage does to it: never touch it. Keyed by the stub's
 * review ID, as a new review isn't followed either.
 */
export function fsrsProblem(
    stub: DetectInput["stub"],
    review: ReviewState,
): Problem | null {
    return review.fsrs
        ? {
              kind: "problem",
              key: `${stub.reviewId}:fsrs`,
              reason: "Bunpro schedules it with FSRS now; unbridge it from its page",
          }
        : null;
}

function contextOf(input: DetectInput, review: ReviewState): Context {
    const { stub, now } = input;
    const counts = countsOf(review);
    // Same item, new review id: the old review's counts don't apply to it.
    const known = review.id !== stub.reviewId ? null : stub.counts;
    const next =
        review.nextReview === null ? null : Date.parse(review.nextReview);
    const parkStage = stageForInterval(
        stub.interval,
        input.modifier,
        input.stageRule,
    );
    return {
        stub,
        review,
        dueInAnki: input.dueInAnki,
        hasHistory: input.hasHistory,
        counts,
        known,
        countsDiffer:
            known?.studied !== counts.studied || known.misses !== counts.misses,
        dueOnBunpro: next !== null && next <= now,
        parkStage,
        // Below Master at most: there is nothing above Master to lower from,
        // to make the item due. A (re)learning card has no interval.
        dueStage:
            stub.cardType === 2 ? Math.min(parkStage, MASTER_STAGE - 1) : null,
        correctDueStage: input.correctDueStage,
    };
}

/**
 * Invariant 3: every answer counted on Bunpro has reached Anki. Finds the
 * answers given elsewhere (handle.ts queues them for Anki), or a reset there.
 * Ends the plan for a reset, or if Bunpro's count of answers rose.
 */
function answersCounted({
    stub,
    known,
    counts,
    review,
}: Context): Step[] | null {
    const answered = known ? counts.studied - known.studied : 0;
    // Fewer answers than the stub recorded, and Bunpro started the review over
    // since the stub was made (its note ID is that time): reset (or mastered)
    // there, which sets `startedAt`. Otherwise the stub was only ahead: the
    // caller adopts Bunpro's counts.
    if (
        known &&
        answered < 0 &&
        review.startedAt !== null &&
        review.startedAt > stub.noteId
    )
        // The next check looks at due status.
        return [{ kind: "bunproReset", review, startedAt: review.startedAt }];
    if (known && answered > 0)
        // Bunpro counts a miss and its wrap-up re-ask as one answer (seen
        // 2026-12-12: Again, Good took a stub from 1/0 to 2/1), so a missed
        // one is Again, Good, as in the browser, and a correct one Good.
        // How many were misses is the rise in the miss count. The handler
        // tells them apart by Bunpro's history where it reaches; the rest
        // collapse into one (missed if any was): their order is unknown, and
        // same-moment repeats would teach FSRS nothing anyway.
        // The next check looks at due status.
        return [
            {
                kind: "found",
                reviewId: review.id,
                misses: counts.misses - known.misses,
                answered,
                review,
            },
        ];
    return null;
}

/**
 * Invariant 2: an item new in Anki is not in reviews on Bunpro. Reconciled by
 * removing it (`ankiNew`). Ends the plan for every stub that is new in Anki.
 */
function newInAnki({ stub, review, hasHistory }: Context): Step[] | null {
    // New in Anki (card type 0, which Anki's `is:new` searches, whatever the
    // queue: a suspended new card is new too): the card was reset, so the
    // item isn't learned. A card given a due date by hand is a review card,
    // not new. Anki has no date for it (`due` is its place in the new queue),
    // so none of the due rules below apply.
    if (stub.cardType !== 0) return null;
    // Added, but the tab closed before it was scheduled: nobody reset
    // it, and the item may well be learned. Never touch Bunpro for it.
    if (!hasHistory)
        return [
            {
                kind: "problem",
                key: `${review.id}:unscheduled`,
                reason: "its stub was never scheduled in Anki; unbridge it and bridge it again",
            },
        ];
    return [{ kind: "ankiNew", review }];
}

/** The step that makes the item due at its stage, or moves a due one there. */
const ankiDueStep = ({ review, dueStage }: Context): Step => ({
    kind: "ankiDue",
    review,
    stage: dueStage,
});

/**
 * Invariant 4: an item due in Anki is due on Bunpro. Reconciled by lowering
 * its stage (`ankiDue`), as Bunpro doesn't show it otherwise: to invariant 6's
 * stage, or once for a (re)learning card. handle.ts raises the item first
 * where needed.
 */
function dueInAnkiIsDueOnBunpro(ctx: Context): Step[] | null {
    return ctx.dueInAnki && !ctx.dueOnBunpro ? [ankiDueStep(ctx)] : null;
}

/**
 * Invariant 3 again: an item mid-wrap-up on Bunpro has its misses reach
 * Anki. Invariants 5 and 6 don't apply to it, but 4 does.
 * Ends the plan if the review has misses pending.
 */
function midWrapUp(ctx: Context): Step[] | null {
    // Mid-wrap-up on Bunpro (a miss given, the re-ask not passed yet; also
    // if the user left it unfinished): the user is answering it, and moving
    // it while due would break Bunpro's re-ask. It's normally due there, as
    // a miss leaves the date alone. But a stage raised meanwhile (as the miss
    // was given, or by hand) dates it ahead and keeps the miss: then it is
    // made due as usual. Once the wrap-up is passed the answer reaches Anki,
    // and the next check follows Anki again.
    const { review } = ctx;
    return review.pendingMisses > 0
        ? [
              { kind: "unheardMisses", review },
              ...(dueInAnkiIsDueOnBunpro(ctx) ?? [{ kind: "inStep" }]),
          ]
        : null;
}

/** Whether Anki isn't due for the item and isn't (re)learning it: 5 and 6 apply. (Re)learning is Anki's `is:learn`, card type 1 or 3 in whatever queue. */
const settled = ({ stub, dueInAnki }: Context): boolean =>
    !dueInAnki && stub.cardType !== 1 && stub.cardType !== 3;

/**
 * The step that moves the item to its parking stage (invariant 6). Also for a
 * Master item that Master+ brought back: raising it to Master again restarts
 * its date.
 */
const parkStep = ({ review, parkStage }: Context): Park => ({
    kind: "park",
    review,
    stage: parkStage,
});

/**
 * Invariant 5: an item not due in Anki that is not being (re)learned is not
 * due on Bunpro. Reconciled by `park` (to invariant 6's stage). Suspended and
 * buried items are never due in Anki, so they count.
 */
function notDueInAnkiIsNotDueOnBunpro(ctx: Context): Step[] | null {
    return settled(ctx) && ctx.dueOnBunpro ? [parkStep(ctx)] : null;
}

/**
 * Invariant 6: an item that is not being (re)learned is at the stage its Anki
 * interval gives (stageForInterval): under Later the lowest Bunpro stage at
 * least as long (or Master if none), under Earlier the highest no longer.
 * Reconciled by `park`; for an item due on both sides, which stays due and so
 * is below Master at most, by `ankiDue`, in a full check only: a quick one
 * runs before review sessions, which mustn't wait longer for it.
 */
function atStageForInterval(ctx: Context): Step[] | null {
    if (settled(ctx))
        return !ctx.dueOnBunpro && ctx.review.streak !== ctx.parkStage
            ? [parkStep(ctx)]
            : null;
    // Rule 4 has had the items not due on Bunpro: this one is due on both.
    return ctx.correctDueStage &&
        ctx.dueStage !== null &&
        ctx.review.streak !== ctx.dueStage
        ? [ankiDueStep(ctx)]
        : null;
}

/** The local calendar date of `at`, as the time it starts. */
const dateOf = (at: number) => new Date(at).setHours(0, 0, 0, 0);

/**
 * Not an invariant: what keeps rule 5 from being needed. A stage's days count
 * from when it's set, so a date before Anki's would bring the item back too
 * early: the stage is set again once that reaches Anki's date. Comes after
 * rules 4 to 6, so a settled item here is at `parkStage` and not due on Bunpro.
 */
function dateBeforeAnkis(
    ctx: Context,
    { now, modifier, timeZone, ankiDay }: DetectInput,
): Step[] | null {
    const { stub, review, parkStage } = ctx;
    const dueAt = ankiDay && dayStarts(ankiDay, stub.due);
    // Not Master: Master+ dates it differently, so it might never get there.
    if (
        !ctx.correctDueStage ||
        !settled(ctx) ||
        parkStage >= MASTER_STAGE ||
        review.nextReview === null ||
        dueAt === null
    )
        return null;
    // Predicted only for a date that's early now: it reads the zone's calendar.
    if (dateOf(Date.parse(review.nextReview)) >= dateOf(dueAt)) return null;
    const set = nextReviewDates(now, parkStage, modifier, timeZone);
    // Which timing the user has can't be read, so both must reach Anki's.
    // Hourly's by the time: Anki's day may start after the hour it gives.
    // Daily's by the date only, as it always gives 3 AM.
    // Once set, Bunpro's date is Anki's or later, so it isn't set again.
    return set.hourly >= dueAt && dateOf(set.daily) >= dateOf(dueAt)
        ? [{ ...parkStep(ctx), dueAt }]
        : null;
}

/**
 * Invariants 1 and 2 for an item removed from reviews on Bunpro: not in
 * reviews is right if it's new in Anki, else it is added back (`addBack`).
 * It comes back at stage 0, due now: right if Anki is (re)learning it; else
 * invariant 6 moves it to its stage, due if Anki is, else parked (invariant 5).
 */
function removedFromReviews(input: DetectInput, review: ReviewState): Plan {
    if (input.stub.cardType === 0)
        return { kind: "steps", steps: [{ kind: "inStep" }] };
    const ctx = contextOf(input, review);
    let move: AddBack["move"] = null;
    if (settled(ctx)) move = { stage: ctx.parkStage, due: false };
    else if (ctx.dueStage !== null) move = { stage: ctx.dueStage, due: true };
    return { kind: "steps", steps: [{ kind: "addBack", review, move }] };
}

export function detect(input: DetectInput): Plan {
    const { review } = input;
    const newer = newerProblem(input.stub);
    if (newer) return newer;
    if (!review) return notFoundProblem(input.stub);
    const fsrs = fsrsProblem(input.stub, review);
    if (fsrs) return fsrs;
    if (input.removed) return removedFromReviews(input, review);
    const ctx = contextOf(input, review);
    const steps: Step[] = [];
    // Same item, new review id: the stub follows it. A safeguard for a case
    // not seen in practice (reset and remove/re-add keep the id, checked
    // 2026-12-15; the account was checked).
    if (review.id !== input.stub.reviewId)
        steps.push({ kind: "reviewReplaced", reviewId: review.id });

    // Answers given elsewhere first.
    const found = answersCounted(ctx);
    if (found) return { kind: "steps", steps: [...steps, ...found] };
    const fresh = newInAnki(ctx);
    if (fresh) return { kind: "steps", steps: [...steps, ...fresh] };
    if (ctx.countsDiffer) steps.push({ kind: "counts", counts: ctx.counts });
    const wrapUp = midWrapUp(ctx);
    if (wrapUp) return { kind: "steps", steps: [...steps, ...wrapUp] };
    const due =
        dueInAnkiIsDueOnBunpro(ctx) ??
        notDueInAnkiIsNotDueOnBunpro(ctx) ??
        atStageForInterval(ctx) ??
        dateBeforeAnkis(ctx, input);
    return {
        kind: "steps",
        steps: [...steps, ...(due ?? [{ kind: "inStep" }])],
    };
}
