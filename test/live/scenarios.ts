/**
 * The write run's steps (bunpro.write.ts), kept apart so that the normal suite
 * can run them against a fake. They write with the script's own functions, and
 * read the item again after each write.
 */
import { expect } from "vitest";

import { strictIntervalModifier } from "@/bunpro/account";
import { bunproRequest } from "@/bunpro/api";
import {
    fetchRecordsFor,
    type ReviewFound,
    reviewInReply,
    type ReviewState,
} from "@/bunpro/items";
import { type QueueEntry, readReviewQueue } from "@/bunpro/queue";
import { MASTER_STAGE, stageDays } from "@/bunpro/stages";
import { addReview, removeReview, setStreak } from "@/bunpro/streak";
import { messageOf } from "@/util";

import { sessionProblems, totalDueVocab } from "./checks";
import { allowWrites, lastReply } from "./gm";
import {
    DESU,
    GINKOU,
    WHITELIST,
    type Whitelisted,
    whitelisted,
    WO,
} from "./whitelist";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** An item to be changed, as it was at the start. */
interface Target {
    item: Whitelisted;
    original: ReviewState;
    removed: boolean;
}

export interface Run {
    ginkou: Target;
    desu: Target;
    wo: Target;
    /** The items a write was sent for: the ones to restore. */
    changed: Set<Target>;
}

const isDue = ({ nextReview }: ReviewState) =>
    Date.parse(nextReview ?? "") <= Date.now() + MINUTE;

async function read(item: Whitelisted): Promise<ReviewFound> {
    const found = await fetchRecordsFor([item]);
    const [record] = found;
    if (!record || found.length !== 1)
        throw new Error(`${item.title}: not exactly one review record`);
    return record;
}

/** Why 銀行 mustn't be moved; null if it may. */
function unfitToMove({ review, removed }: ReviewFound): string | null {
    if (removed) return "it's removed from reviews";
    if (review.streak < 3 || review.streak > MASTER_STAGE)
        return "its stage isn't 3..12";
    // Moving a due item would lose that review.
    return Date.parse(review.nextReview ?? "") > Date.now()
        ? null
        : "its next review isn't in the future";
}

/** Why です or を mustn't be added and removed; null if it may. */
function unfitToAdd({ review, removed }: ReviewFound): string | null {
    // Removing it at the end would lose what it has.
    if (!removed)
        return "it's in reviews (if a killed run left it there, remove it from reviews on Bunpro by hand)";
    return review.timesStudied === 0 ? null : "it has reviews counted";
}

/** The item's record; throws if it mustn't be changed. */
function usable(
    found: ReviewFound[],
    item: Whitelisted,
    unfit: (record: ReviewFound) => string | null,
): ReviewFound {
    const of = found.filter(
        ({ review }) =>
            review.item.type === item.type && review.item.id === item.id,
    );
    const [record] = of;
    let reason: string | null = "not exactly one review record";
    if (record && of.length === 1) {
        if (record.review.fsrs) reason = "it's scheduled by Bunpro's FSRS";
        else if (record.review.pendingMisses !== 0)
            reason = "it's waiting for its wrap-up";
        else reason = unfit(record);
        if (reason === null) return record;
    }
    throw new Error(
        `Nothing was changed. ${item.title} can't be used: ${reason}`,
    );
}

/** Checks the account and the items, and only then allows writes. */
export async function prepare(): Promise<Run> {
    // The account first: a bad token stops the run.
    await strictIntervalModifier("Vocab");

    const found = await fetchRecordsFor(WHITELIST);
    const ginkou = usable(found, GINKOU, unfitToMove);
    const desu = usable(found, DESU, unfitToAdd);
    const wo = usable(found, WO, unfitToAdd);

    console.log(
        "Close all Bunpro tabs: the script there would undo the changes.",
    );
    const guard = allowWrites();
    const target = (item: Whitelisted, record: ReviewFound): Target => {
        guard.register(item, record);
        const { review, removed } = record;
        console.log(
            `${item.title} as it was: ${removed ? "removed from reviews, " : ""}stage ${review.streak}, next review ${review.nextReview}, studied ${review.timesStudied} times, accuracy ${review.accuracy}`,
        );
        return { item, original: review, removed };
    };
    return {
        ginkou: target(GINKOU, ginkou),
        desu: target(DESU, desu),
        wo: target(WO, wo),
        changed: new Set(),
    };
}

/** Adds です and を: at stage 0 and due at once, nothing counted. */
export async function add(run: Run): Promise<void> {
    for (const target of [run.desu, run.wo]) {
        run.changed.add(target);
        await addReview(target.item);
        // The script doesn't read this reply.
        const reply = lastReply("PATCH /reviews/update_via_action_type");
        const { review, removed } = await read(target.item);
        expect(removed).toBe(false);
        expect(reviewInReply(reply, target.original.id)).toEqual(review);
        expect(review).toMatchObject({
            id: target.original.id,
            streak: 0,
            timesStudied: 0,
        });
        expect(isDue(review)).toBe(true);
    }
}

/** Removes です and を again: the same review, with no next one. */
export async function remove(run: Run): Promise<void> {
    for (const target of [run.desu, run.wo]) {
        run.changed.add(target);
        const result = await removeReview(target.original.id, target.item);
        const { review, removed } = await read(target.item);
        expect(removed).toBe(true);
        expect(result).toEqual(review);
        expect(review).toMatchObject({
            id: target.original.id,
            streak: 0,
            nextReview: null,
            timesStudied: 0,
        });
    }
}

/** Sets the stage; the result must be what a read then shows. */
async function move(
    run: Run,
    target: Target,
    stage: number,
): Promise<ReviewState> {
    run.changed.add(target);
    const result = await setStreak(target.original.id, stage);
    const { review, removed } = await read(target.item);
    expect(removed).toBe(false);
    expect(result).toEqual(review);
    expect(review.streak).toBe(stage);
    return review;
}

/** 銀行 down to stage 1: due at once, its history as it was. */
export async function lower(run: Run): Promise<void> {
    const { original } = run.ginkou;
    const review = await move(run, run.ginkou, 1);
    expect(isDue(review)).toBe(true);
    expect(review).toMatchObject({
        timesStudied: original.timesStudied,
        accuracy: original.accuracy,
        startedAt: original.startedAt,
    });
}

/** Up to `stage`: due after that stage's interval. */
async function raiseTo(run: Run, target: Target, stage: number): Promise<void> {
    const modifier = await strictIntervalModifier(target.item.type);
    const before = Date.now();
    const review = await move(run, target, stage);
    const next = Date.parse(review.nextReview ?? "");
    expect(next).toBeGreaterThan(Date.now());
    // Master (about 20 years) and Master+ keep their own dates.
    if (stage === MASTER_STAGE) return;
    // Daily Review Queueing Timing floors to 03:00, Hourly to the hour.
    expect(next).toBeGreaterThanOrEqual(
        before + (stageDays(stage, modifier, "later") - 1) * DAY,
    );
    expect(next).toBeLessThanOrEqual(
        Date.now() + stageDays(stage, modifier, "earlier") * DAY + HOUR,
    );
}

/** 銀行 back to its stage. */
export const raise = (run: Run): Promise<void> =>
    raiseTo(run, run.ginkou, run.ginkou.original.streak);

/** です through every stage, lowest first. */
export async function climb(run: Run): Promise<void> {
    for (let stage = 1; stage <= MASTER_STAGE; stage++)
        await raiseTo(run, run.desu, stage);
}

/**
 * Why a review session mustn't be opened now; null if it may: every due vocab
 * review in it must be a whitelisted item's. Counts only, no items.
 */
export function sessionBlocker(
    entries: QueueEntry[],
    totalDue: unknown,
    now: number,
): string | null {
    // An unreadable time counts as due.
    const due = entries.filter(
        (entry) => entry.type === "Vocab" && !(entry.nextReview > now),
    );
    const others = due.filter((e) => !whitelisted(e.type, e.id)).length;
    if (others > 0) return `${others} due vocab reviews aren't whitelisted`;
    if (typeof totalDue !== "number") return "/user/due has no total_due_vocab";
    return totalDue === due.length
        ? null
        : `/user/due counts ${totalDue} due vocab, the queue ${due.length}`;
}

/** Opens one review session and checks its start; answers nothing. */
export async function reviewSession(): Promise<string | null> {
    const due = await bunproRequest<unknown>("GET", "/user/due");
    const { entries } = await readReviewQueue();
    const blocker = sessionBlocker(entries, totalDueVocab(due), Date.now());
    if (blocker !== null) return blocker;
    const reply = await bunproRequest<unknown>(
        "GET",
        "/reviews/quiz_index?only_review=Vocab",
    );
    expect(sessionProblems(reply)).toEqual([]);
    return null;
}

/** Sends what puts the item back as it was. */
async function putBack({ item, original, removed }: Target): Promise<void> {
    // A write that timed out may still have applied: see what's there.
    const now = await read(item);
    if (removed) {
        if (!now.removed) await removeReview(original.id, item);
        return;
    }
    // The run never removes such an item, and may not add it: only reported.
    if (now.removed) return;
    const { id, streak } = original;
    if (now.review.streak !== streak) await setStreak(id, streak);
    else if (isDue(now.review)) {
        // Only raising gives a new date.
        await setStreak(id, streak - 1);
        await setStreak(id, streak);
    }
}

/** Puts one item back; what's wrong with it if that didn't work, else null. */
async function restoreItem(target: Target): Promise<string | null> {
    const { item, original, removed: wasRemoved } = target;
    let failure = "";
    try {
        await putBack(target);
    } catch (error) {
        failure = ` (${messageOf(error)})`;
    }

    const was = wasRemoved
        ? `${item.title} was removed from reviews`
        : `${item.title} was stage ${original.streak}, next review ${original.nextReview}`;
    try {
        const { review, removed } = await read(item);
        if (!wasRemoved)
            console.log(
                `${was}; now ${review.nextReview}. Counted from now, so not restored exactly.`,
            );
        if (
            removed === wasRemoved &&
            (removed || review.streak === original.streak)
        )
            return null;
        return `${was}; now ${removed ? "removed" : `stage ${review.streak}`}${failure}`;
    } catch (error) {
        return `${was}; it couldn't be read: ${messageOf(error)}${failure}`;
    }
}

/** Restores every changed item, whatever happened to the others. */
export async function restore(run: Run): Promise<void> {
    const problems: string[] = [];
    for (const target of run.changed) {
        const problem = await restoreItem(target);
        if (problem !== null) problems.push(problem);
    }
    if (problems.length > 0)
        throw new Error(
            `Not restored, put back by hand. ${problems.join("; ")}`,
        );
}
