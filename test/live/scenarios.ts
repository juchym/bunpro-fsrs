/**
 * The write run's steps (bunpro.write.ts), kept apart so that the normal suite
 * can run them against a fake. They write with the script's own functions, and
 * read the item again after each write.
 */
import { expect } from "vitest";

import { countsOf } from "@/anki/stubs";
import { accountTimeZone, strictIntervalModifier } from "@/bunpro/account";
import { BunproError, bunproRequest } from "@/bunpro/api";
import { fetchHistory } from "@/bunpro/history";
import {
    fetchRecordsFor,
    type ReviewFound,
    reviewInReply,
    type ReviewState,
} from "@/bunpro/items";
import { type QueueEntry, readReviewQueue } from "@/bunpro/queue";
import { MASTER_STAGE, nextReviewDates, stageDays } from "@/bunpro/stages";
import { addReview, removeReview, setStreak } from "@/bunpro/streak";
import { messageOf } from "@/util";

import {
    listsHolding,
    sessionId,
    sessionProblems,
    strangerProblems,
    totalDueVocab,
} from "./checks";
import { allowWrites, lastReply, together } from "./gm";
import type { WriteGuard } from "./guard";
import { WHITELIST, type Whitelisted, whitelisted } from "./whitelist";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** What a miss says was typed. */
const WRONG_ANSWER = "test";

/** An item to be changed: at the start it was removed from reviews. */
interface Target {
    item: Whitelisted;
    reviewId: number;
}

export interface Run {
    guard: WriteGuard;
    /** In the whitelist's order. */
    targets: [Target, Target, ...Target[]];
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

/** The item's record; throws if it mustn't be changed. */
function usable(found: ReviewFound[], item: Whitelisted): ReviewFound {
    const of = found.filter(
        ({ review }) =>
            review.item.type === item.type && review.item.id === item.id,
    );
    const [record] = of;
    let reason = "not exactly one review record";
    if (record && of.length === 1) {
        const { review, removed } = record;
        if (review.fsrs) reason = "it's scheduled by Bunpro's FSRS";
        else if (review.pendingMisses !== 0)
            reason = "it's waiting for its wrap-up";
        // Removing it at the end would lose what it has.
        else if (!removed)
            reason =
                "it's in reviews (if a killed run left it there, remove it from reviews on Bunpro by hand)";
        else if (review.timesStudied !== 0) reason = "it has reviews counted";
        else return record;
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
    for (const item of WHITELIST) usable(found, item);

    console.log(
        "Close all Bunpro tabs: the script there would undo the changes.",
    );
    const guard = allowWrites();
    const target = (item: Whitelisted): Target => {
        const record = usable(found, item);
        guard.register(item, record);
        console.log(`${item.title} as it was: removed from reviews`);
        return { item, reviewId: record.review.id };
    };
    const [first, second, ...others] = WHITELIST;
    return {
        guard,
        targets: [target(first), target(second), ...others.map(target)],
        changed: new Set(),
    };
}

/** Adds the items: at stage 0 and due at once, nothing counted. */
async function add(run: Run): Promise<void> {
    for (const target of run.targets) {
        run.changed.add(target);
        await addReview(target.item);
        // The script doesn't read this reply.
        const reply = lastReply("PATCH /reviews/update_via_action_type");
        const { review, removed } = await read(target.item);
        expect(removed).toBe(false);
        expect(reviewInReply(reply, target.reviewId)).toEqual(review);
        expect(review).toMatchObject({
            id: target.reviewId,
            streak: 0,
            timesStudied: 0,
        });
        expect(isDue(review)).toBe(true);
    }
}

/**
 * What a removed word still has counted, which nothing here can undo; null if
 * nothing.
 */
function stillCounted(
    item: Whitelisted,
    { timesStudied, pendingMisses }: ReviewState,
): string | null {
    return timesStudied === 0 && pendingMisses === 0
        ? null
        : `${item.title} still has ${timesStudied} times studied and ${pendingMisses} pending misses: reset it on Bunpro by hand`;
}

/** Removes the items again: the same reviews, with no next one. */
async function remove(run: Run): Promise<void> {
    for (const target of run.targets) {
        run.changed.add(target);
        const result = await removeReview(target.reviewId, target.item);
        const { review, removed } = await read(target.item);
        expect(removed).toBe(true);
        expect(result).toEqual(review);
        expect(review).toMatchObject({
            id: target.reviewId,
            streak: 0,
            nextReview: null,
        });
        const left = stillCounted(target.item, review);
        if (left !== null) throw new Error(`Not restored. ${left}`);
    }
}

/** Adds the items, does `part`, and removes them again. */
async function withWords<T>(run: Run, part: () => Promise<T>): Promise<T> {
    await add(run);
    const result = await part();
    await remove(run);
    return result;
}

/** Sets the stage; the result must be what a read then shows. */
async function move(
    run: Run,
    target: Target,
    stage: number,
): Promise<ReviewState> {
    run.changed.add(target);
    const result = await setStreak(target.reviewId, stage);
    const { review, removed } = await read(target.item);
    expect(removed).toBe(false);
    expect(result).toEqual(review);
    expect(review.streak).toBe(stage);
    return review;
}

/** Up to `stage`: due after that stage's interval. */
async function raiseTo(
    run: Run,
    target: Target,
    stage: number,
): Promise<ReviewState> {
    const modifier = await strictIntervalModifier(target.item.type);
    const timeZone = await accountTimeZone();
    const before = Date.now();
    const review = await move(run, target, stage);
    const next = Date.parse(review.nextReview ?? "");
    expect(next).toBeGreaterThan(Date.now());
    // Master (about 20 years) and Master+ keep their own dates.
    if (stage === MASTER_STAGE) return review;
    // Daily Review Queueing Timing floors to 03:00, Hourly to the hour.
    expect(next).toBeGreaterThanOrEqual(
        before + (stageDays(stage, modifier, "later") - 1) * DAY,
    );
    expect(next).toBeLessThanOrEqual(
        Date.now() + stageDays(stage, modifier, "earlier") * DAY + HOUR,
    );
    // The script counts on no earlier date (see nextReviewDates).
    expect(next).toBeGreaterThanOrEqual(
        nextReviewDates(before, stage, modifier, timeZone).daily,
    );
    return review;
}

/** The first item through every stage, lowest first, then down again. */
export const stages = (run: Run): Promise<void> =>
    withWords(run, async () => {
        const [first] = run.targets;
        for (let stage = 1; stage <= MASTER_STAGE; stage++)
            await raiseTo(run, first, stage);
        for (const stage of [MASTER_STAGE - 1, 0])
            expect(isDue(await move(run, first, stage))).toBe(true);
    });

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

/** sessionBlocker, on what Bunpro has now. */
async function blockedNow(): Promise<string | null> {
    const due = await bunproRequest<unknown>("GET", "/user/due");
    const { entries } = await readReviewQueue();
    return sessionBlocker(entries, totalDueVocab(due), Date.now());
}

/**
 * Opens one review session, if it may, and checks its start with `problems`
 * (by default: it holds the whitelisted items and no others); answers nothing.
 */
export async function reviewSession(
    problems = sessionProblems,
): Promise<{ blocked: string } | { sessionId: number; reply: unknown }> {
    const blocked = await blockedNow();
    if (blocked !== null) return { blocked };
    const reply = await bunproRequest<unknown>(
        "GET",
        "/reviews/quiz_index?only_review=Vocab",
    );
    expect(problems(reply)).toEqual([]);
    return { sessionId: sessionId(reply), reply };
}

/** Sends one answer, as Bunpro's page does. */
type Send = (target: Target, correct: boolean) => Promise<unknown>;

/** Sends answers to the session just opened. */
function sender(run: Run, id: number): Send {
    run.guard.openedSession(id);
    return (target, correct) =>
        bunproRequest("POST", `/reviews/${target.reviewId}/update`, {
            review_session_id: id,
            correct,
            ...(correct ? {} : { incorrect_answer: WRONG_ANSWER }),
            fsrs_input: null,
            loaded_review_ids: run.targets.map((t) => t.reviewId),
            deck_id: null,
            only_review: "Vocab",
        });
}

/**
 * Adds the items, does `arrange`, opens a session for them, runs `answering`
 * and removes them again. Returns why no session could be opened; else null.
 */
async function inSession(
    run: Run,
    answering: (send: Send) => Promise<void>,
    arrange: (run: Run) => Promise<void> = () => Promise.resolve(),
): Promise<string | null> {
    // Asked before adding too, so that a blocked scenario changes nothing.
    const blocked = await blockedNow();
    if (blocked !== null) return blocked;
    return withWords(run, async () => {
        await arrange(run);
        const session = await reviewSession();
        if ("blocked" in session) return session.blocked;
        await answering(sender(run, session.sessionId));
        return null;
    });
}

/** Sends a request and its copy before either reply; both must succeed. */
async function twice(send: () => Promise<unknown>): Promise<void> {
    // Both are waited for: the restore mustn't run while one is on its way.
    const copies = together(() => [send(), send()]);
    for (const sent of await Promise.allSettled(copies))
        if (sent.status === "rejected") throw sent.reason;
}

/**
 * The answered words' answers in Bunpro's history from the hour `from` on:
 * correct or not. An earlier run's may be among them.
 */
async function historyFrom(run: Run, from: number) {
    const history = await fetchHistory();
    const of = ({ reviewId }: Target) =>
        history
            .filter((e) => e.reviewId === reviewId && e.hour >= from)
            .map((e) => e.correct)
            .sort();
    const [first, second] = run.targets;
    return { first: of(first), second: of(second) };
}

/** The history with one answer more for each word. */
const oneMore = (
    { first, second }: Awaited<ReturnType<typeof historyFrom>>,
    correct: boolean,
    secondCorrect = correct,
) => ({
    first: [...first, correct].sort(),
    second: [...second, secondCorrect].sort(),
});

const thisHour = () => Math.floor(Date.now() / HOUR) * HOUR;

/** The word as it is after one counted answer and no more. */
async function countedOnce(
    { item }: Target,
    accuracy: number,
    misses: number,
): Promise<ReviewState> {
    const { review } = await read(item);
    expect(review).toMatchObject({
        timesStudied: 1,
        accuracy,
        pendingMisses: 0,
    });
    expect(countsOf(review)).toEqual({ studied: 1, misses });
    return review;
}

/** Correct on the first try: also up a stage, and due later. */
async function passedFirstTry(target: Target): Promise<ReviewState> {
    const review = await countedOnce(target, 100, 0);
    expect(review.streak).toBe(1);
    expect(Date.parse(review.nextReview ?? "")).toBeGreaterThan(Date.now());
    return review;
}

/** Passed after its misses: one wrong answer, however many there were. */
const wrappedUp = (target: Target) => countedOnce(target, 0, 1);

/** Waiting for the wrap-up, with nothing counted. */
async function waiting(
    { item }: Target,
    pendingMisses: number,
): Promise<ReviewState> {
    const { review } = await read(item);
    expect(review).toMatchObject({ timesStudied: 0, pendingMisses });
    return review;
}

/** Missed and waiting for the wrap-up: nothing counted, the stage not raised. */
async function missed(target: Target, pendingMisses: number): Promise<void> {
    const review = await waiting(target, pendingMisses);
    // It was added at stage 0.
    expect(review.streak).toBeLessThanOrEqual(0);
}

/**
 * Moving an item keeps what Bunpro counted (the script relies on it): up to
 * stage 2, then down to 1 and 0, due at once.
 */
async function moveCounted(
    run: Run,
    target: Target,
    { startedAt }: ReviewState,
): Promise<void> {
    const kept = {
        timesStudied: 1,
        accuracy: 100,
        pendingMisses: 0,
        startedAt,
    };
    expect(await raiseTo(run, target, 2)).toMatchObject(kept);
    for (const stage of [1, 0]) {
        const review = await move(run, target, stage);
        expect(isDue(review)).toBe(true);
        expect(review).toMatchObject(kept);
    }
}

/**
 * A correct answer sent twice counts once: the first word's copy at the same
 * moment, the second's after the reply. Then the first is moved.
 */
export async function answerCorrectly(run: Run): Promise<string | null> {
    const from = thisHour();
    return inSession(run, async (send) => {
        const [one, two] = run.targets;
        const before = await historyFrom(run, from);
        await twice(() => send(one, true));
        const answered = await passedFirstTry(one);
        await send(two, true);
        const first = await passedFirstTry(two);
        await send(two, true);
        // The script's repeat check rests on the copy changing nothing.
        expect((await read(two.item)).review).toEqual(first);
        expect(await historyFrom(run, from)).toEqual(oneMore(before, true));
        await moveCounted(run, one, answered);
    });
}

/**
 * Misses and then a pass, each sent twice: the first word's copies at the same
 * moment, the second's after the reply. A miss copied after the reply counts
 * again; one copied at the same moment may or may not.
 */
export async function answerAfterMisses(run: Run): Promise<string | null> {
    const from = thisHour();
    return inSession(run, async (send) => {
        const [one, two] = run.targets;
        const before = await historyFrom(run, from);
        await twice(() => send(one, false));
        const { review } = await read(one.item);
        observe(FIRST_WORD, "miss sent twice at once", review);
        // Bunpro counted 1 on 2026-12-23 and 12-26, 2 on 12-29.
        expect([1, 2]).toContain(review.pendingMisses);
        await missed(one, review.pendingMisses);
        await send(two, false);
        await missed(two, 1);
        await send(two, false);
        await missed(two, 2);
        expect(await historyFrom(run, from)).toEqual(before);

        await twice(() => send(one, true));
        await wrappedUp(one);
        await send(two, true);
        const first = await wrappedUp(two);
        await send(two, true);
        expect((await read(two.item)).review).toEqual(first);
        expect(await historyFrom(run, from)).toEqual(oneMore(before, false));
    });
}

/** Due at `stage`: raised past it and lowered to it, as the script does. */
async function dueAt(
    run: Run,
    target: Target,
    stage: number,
): Promise<ReviewState> {
    await raiseTo(run, target, stage + 1);
    const review = await move(run, target, stage);
    expect(isDue(review)).toBe(true);
    return review;
}

/** Both words due at stage 5, where a rise and a drop show. */
async function atStageFive(run: Run): Promise<void> {
    const [one, two] = run.targets;
    await dueAt(run, one, 5);
    await dueAt(run, two, 5);
}

const FIRST_WORD = "first word";
const SECOND_WORD = "second word";

/** A line of what one live run shows of Bunpro: no IDs, tokens or replies. */
function observe(word: string, step: string, review: ReviewState): void {
    console.log(
        `${word}, ${step}: stage ${review.streak}, ${isDue(review) ? "due" : "not due"}, pendingMisses ${review.pendingMisses}, timesStudied ${review.timesStudied}, accuracy ${review.accuracy}`,
    );
}

/** The status of an HTTP error reply; null for any other failure. */
function refusedWith(error: unknown): string | null {
    if (!(error instanceof BunproError)) return null;
    return / responded (\d+)$/.exec(error.message)?.[1] ?? null;
}

/**
 * The word's stage changes while a session is open: does Bunpro count the
 * answers after that, and from which stage?
 */
export async function answerAfterStageChange(run: Run): Promise<string | null> {
    const from = thisHour();
    return inSession(
        run,
        async (send) => {
            const [one, two] = run.targets;
            const before = await historyFrom(run, from);
            await dueAt(run, one, 7);
            await dueAt(run, two, 7);

            await send(one, true);
            observe(
                FIRST_WORD,
                "correct answer (expected stage 8 if counted from the set stage, 6 if from the session's)",
                await countedOnce(one, 100, 0),
            );
            await send(two, false);
            observe(SECOND_WORD, "miss", await waiting(two, 1));
            await send(two, true);
            observe(SECOND_WORD, "pass", await wrappedUp(two));
            expect(await historyFrom(run, from)).toEqual(
                oneMore(before, true, false),
            );
        },
        atStageFive,
    );
}

/**
 * Misses the first word once and the second `secondMisses` times, then moves
 * both while they wait: the first up to stage 8, the second to 8 and down to 7.
 * Returns them as they are then.
 */
async function moveInWrapup(
    run: Run,
    send: Send,
    secondMisses: 1 | 2,
): Promise<[ReviewState, ReviewState]> {
    const [one, two] = run.targets;
    await send(one, false);
    observe(FIRST_WORD, "miss", await waiting(one, 1));
    await send(two, false);
    observe(SECOND_WORD, "miss", await waiting(two, 1));
    if (secondMisses === 2) {
        await send(two, false);
        observe(SECOND_WORD, "second miss", await waiting(two, 2));
    }

    const first = await raiseTo(run, one, 8);
    observe(FIRST_WORD, "raised to 8", first);
    const second = await dueAt(run, two, 7);
    observe(SECOND_WORD, "set to 8, then 7", second);
    return [first, second];
}

/** Sends a pass that Bunpro may refuse or not count, and prints what it did. */
async function tryPass(
    send: Send,
    target: Target,
    word: string,
    before: ReviewState,
): Promise<void> {
    let status: string | null = null;
    try {
        await send(target, true);
    } catch (error) {
        status = refusedWith(error);
        if (status === null) throw error;
        console.log(`${word}, pass: refused with ${status}`);
    }
    const { review } = await read(target.item);
    if (status === null && review.timesStudied === before.timesStudied)
        console.log(`${word}, pass: accepted, but not counted`);
    observe(word, "after the pass", review);
}

/** The answers in `now` that `before` lacks, in words. */
function newEntries(before: boolean[], now: boolean[]): string {
    const rest = [...now];
    for (const correct of before) {
        const i = rest.indexOf(correct);
        if (i !== -1) rest.splice(i, 1);
    }
    return (
        rest.map((c) => (c ? "correct" : "not correct")).join(", ") || "none"
    );
}

/** Passes both words that were moved in their wrap-up, and prints the result. */
async function passMoved(
    run: Run,
    send: Send,
    [first, second]: [ReviewState, ReviewState],
    from: number,
    before: Awaited<ReturnType<typeof historyFrom>>,
): Promise<void> {
    const [one, two] = run.targets;
    await tryPass(send, one, FIRST_WORD, first);
    await tryPass(send, two, SECOND_WORD, second);
    const now = await historyFrom(run, from);
    console.log(
        `${FIRST_WORD}, new history entries: ${newEntries(before.first, now.first)}`,
    );
    console.log(
        `${SECOND_WORD}, new history entries: ${newEntries(before.second, now.second)}`,
    );
}

/** Words waiting for their wrap-up are moved, and passed in the same session. */
export async function passMovedInSession(run: Run): Promise<string | null> {
    const from = thisHour();
    return inSession(
        run,
        async (send) => {
            const before = await historyFrom(run, from);
            const moved = await moveInWrapup(run, send, 1);
            await passMoved(run, send, moved, from, before);
        },
        atStageFive,
    );
}

/** Prints where a new session has the words, which it may lack. */
function observeSession(run: Run, reply: unknown): void {
    const [one, two] = run.targets;
    for (const [word, { item }] of [
        [FIRST_WORD, one],
        [SECOND_WORD, two],
    ] as const)
        console.log(
            `${word}, in the new session: ${listsHolding(reply, item).join(" and ") || "neither list"}`,
        );
    const total = (list: string) =>
        `total_pending_${list}_count ${String(Reflect.get(Object(reply), `total_pending_${list}_count`))}`;
    console.log(`new session: ${total("attempt")}, ${total("wrapup")}`);
}

/** Words waiting for their wrap-up are moved, and passed in a new session. */
export async function passMovedInNewSession(run: Run): Promise<string | null> {
    const from = thisHour();
    return inSession(
        run,
        async (send) => {
            const before = await historyFrom(run, from);
            const moved = await moveInWrapup(run, send, 2);
            const session = await reviewSession(strangerProblems);
            if ("blocked" in session) {
                console.log(`new session: blocked, ${session.blocked}`);
                return;
            }
            observeSession(run, session.reply);
            const again = sender(run, session.sessionId);
            await passMoved(run, again, moved, from, before);
        },
        atStageFive,
    );
}

/**
 * Removes one item again if it's in reviews; what's wrong with it if that
 * didn't work, else null.
 */
async function restoreItem({ item, reviewId }: Target): Promise<string | null> {
    let failure = "";
    try {
        // A write that timed out may still have applied: see what's there.
        if (!(await read(item)).removed) await removeReview(reviewId, item);
    } catch (error) {
        failure = ` (${messageOf(error)})`;
    }

    const was = `${item.title} was removed from reviews`;
    try {
        const { review, removed } = await read(item);
        return removed
            ? stillCounted(item, review)
            : `${was}; now stage ${review.streak}${failure}`;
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
