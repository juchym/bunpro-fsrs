/**
 * Forwards Bunpro answers to the stubs in Anki: a miss is Again (the stub goes
 * into its one relearning step, like Bunpro's wrap-up), a correct answer is
 * Good (a wrap-up answer graduates the stub back to review).
 *
 * Answers go one at a time, in order, across all Bunpro tabs (a Web Lock:
 * the waiting answers are shared, so two tabs must not send the same one).
 * Each answer waits in the queue's storage (IndexedDB) from the moment it's captured
 * (or found by syncing, or made by a lesson) until Anki has it; if Anki can't
 * take it (not running, or the card is open in Anki's reviewer), it's retried
 * with the next answer, page load or sync (every minute). A suspended or
 * buried stub's answer is dropped with a warning, so it can't hold up the
 * others.
 *
 * `applyToStub` answers the stub and records Bunpro's counts. Each answer gets
 * a Log entry of its own as Anki takes it, and the Bunpro item follows Anki
 * (is re-parked) once for the waiting answers of a review: after its last one.
 * `afterAnswers` runs syncing under the same lock, after the waiting answers,
 * and `underLock` anything else that must not overlap them (bridging).
 */
import { AnkiError } from "@/anki/connect";
import {
    ankiDayOrNull,
    answerStub,
    answersSince,
    blockedBy,
    countsOf,
    cardState,
    findStubByReviewId,
    openMisses,
    reviewEases,
    reviewRows,
    type Stub,
    writeCounts,
} from "@/anki/stubs";
import { pausedForAccount } from "@/bunpro/account";
import type { BunproAnswer } from "@/bunpro/answers";
import { fetchReviewsFor, type ReviewState } from "@/bunpro/items";

import { QueueStorageError } from "@/queueDb";
import { markSynced, tracked } from "@/status";

import { bridgeLesson, lessonAnswers, takeLesson } from "./autoBridge";
import type { Answer } from "./events";
import {
    answerEntry,
    answerReason,
    blockedEntry,
    heldEntry,
    itemStats,
    noticeReport,
    stubStats,
} from "./entries";
import { leftOut } from "./handle";
import { followAnki } from "./repark";
import { recoverSending } from "./sending";
import {
    adoptLegacyAnswers,
    answerKey,
    deleteAnswer,
    deleteSending,
    type CardStats,
    type Lesson,
    loadAnswers,
    loadLink,
    saveAnswersAndEndFlight,
    saveSending,
    type StoredAnswer,
} from "@/storage";
import { notify } from "@/ui/notice";
import { messageOf } from "@/util";

let chain: Promise<void> = Promise.resolve();

const LOCK_NAME = "bunpro-fsrs-forward";

/** Runs `task` while no other Bunpro tab is forwarding answers. */
async function exclusive<T>(task: () => Promise<T>): Promise<T> {
    // Web Locks are per origin, so every bunpro.jp tab shares this one.
    if (!("locks" in navigator)) return task();
    // Set inside the callback, which TypeScript doesn't follow.
    let ran = false as boolean;
    try {
        return await navigator.locks.request(LOCK_NAME, async () => {
            ran = true;
            return task();
        });
    } catch (error) {
        if (ran) throw error;
        // No lock here (e.g. a sandbox refusing it): one tab at a time is
        // better than none forwarding at all.
        console.warn("bunpro-fsrs: no Web Lock, forwarding without one", error);
        return task();
    }
}

/** Runs `task` after the ones before it, under the lock. */
export function enqueue(task: () => Promise<unknown>): void {
    chain = chain
        .then(() => exclusive(task))
        .then(
            () => undefined,
            (error: unknown) => {
                if (error instanceof QueueStorageError)
                    notify("error", error.message);
                else console.error(error);
            },
        );
}

/** Like `enqueue`, but gives the task's result, or rejects with its error. */
export function underLock<T>(task: () => Promise<T>): Promise<T> {
    const run = chain.then(() => exclusive(task));
    chain = run.then(
        () => undefined,
        () => undefined,
    );
    return run;
}

/**
 * Runs `task` under the lock once waiting answers are sent (as far as they
 * can be), so syncing never works from a stub an answer hasn't reached yet.
 */
export const afterAnswers = <T>(task: () => Promise<T>): Promise<T> =>
    underLock(async () => {
        await flushPending();
        return task();
    });

/**
 * Stores the answer as waiting at once, then sends the waiting answers in
 * order. Stored first, so syncing (in any tab) knows the stub has an answer on
 * its way and doesn't take Bunpro's higher count for an answer given
 * elsewhere; and an answer survives the tab closing before it's sent. A lesson
 * answer is stored with the answers it stands for (lessonAnswers). If the
 * queue's storage can't be written, the user is told and the answer is lost.
 */
export function forwardAnswer(answer: BunproAnswer): void {
    if (!loadLink()) return;
    const lesson = takeLesson(answer.reviewId);
    const grade = answer.correct ? 3 : 1;
    const answers: StoredAnswer[] = lesson
        ? lessonAnswers(answer.reviewId, lesson, answer.correct, answer.at)
        : [{ reviewId: answer.reviewId, grade, at: answer.at }];
    // Stored without waiting for the lock; the flush (and any sync after it
    // in this tab) starts once it is.
    const stored = saveAnswersAndEndFlight(answers, answer.token).then(
        () => true,
        (error: unknown) => {
            notify("error", messageOf(error));
            return false;
        },
    );
    enqueue(async () => {
        if (await stored) await flushPending();
    });
}

/** An answer Anki took, and the card as it left it (null if it couldn't be read). */
interface Sent {
    stored: StoredAnswer;
    state: CardStats | null;
    /** Bunpro's state of the review, for the Log. */
    review: ReviewState | null;
}

/** What the waiting answers of one review did so far in a flush. */
interface Run {
    /** The last of them: what Bunpro follows. */
    sent?: Sent;
    /** The lesson, once the answer carrying it was met. */
    lesson?: Lesson;
    /**
     * Bunpro's state for the lesson's answers, whose counts are recorded; null
     * if it couldn't be had. Read once a run, also if the lesson's first
     * answers went in an earlier one.
     */
    review?: ReviewState | null;
}

/**
 * Forwards waiting answers. Each review's answers are a queue of their own,
 * sent in order: one that has to wait holds up only its review's later
 * answers. A problem for every answer (Anki unreachable, another Bunpro
 * account) ends the flush. Call it under the lock (afterAnswers).
 */
export function flushPending(): Promise<void> {
    return tracked(async () => {
        // A tab still running an older script version may have written the old list.
        await adoptLegacyAnswers();
        // One run per review: answers of several reviews may be interleaved in the
        // queue (found at the same moment), but each review is followed once.
        await sendWaiting(new Map());
    });
}

/** Sends the waiting answers, a run for each review in `runs`. */
async function sendWaiting(runs: Map<number, Run>): Promise<void> {
    // Reviews whose queue has to wait.
    const held = new Set<number>();
    for (;;) {
        const waiting = await loadAnswers();
        const next = waiting.find((a) => !held.has(a.reviewId));
        if (!next) return;
        // The Bunpro item follows Anki only after the last waiting answer of
        // the review: not after each of several.
        const last = waiting.every(
            (a) => a === next || a.reviewId !== next.reviewId,
        );
        const run = runs.get(next.reviewId) ?? {};
        runs.set(next.reviewId, run);
        const outcome = await forward(next, run, last);
        if (outcome === "stop") return;
        if (outcome === "hold") {
            held.add(next.reviewId);
            continue;
        }
        await deleteAnswer(next);
        if (last) runs.delete(next.reviewId);
    }
}

/**
 * What became of a waiting answer: `done` (sent, or nothing to send it to),
 * `hold` (the stub can't take it now: it and its review's later answers wait,
 * the other reviews go on) or `stop` (a problem for every answer: the flush ends).
 */
type Outcome = "done" | "hold" | "stop";

/** Whether the user was told Anki can't take answers; cleared when one is sent. */
let ankiProblemTold = false;

/** The warning shown for each held answer, until it's sent: a retry meets it again. */
const warned = new Map<string, string>();

/** Warns that a waiting answer is held, once for each reason until it's sent. */
async function warnOnce(
    stored: StoredAnswer,
    stub: Stub,
    reason: string,
    review: ReviewState | null,
): Promise<void> {
    const key = answerKey(stored);
    const text = heldEntry(stub.name, stored.grade, reason);
    if (warned.get(key) === text) return;
    warned.set(key, text);
    await warnUnsent(stub, text, review);
}

/** Logs a warning about an answer Anki didn't take: the card is as it was. */
async function warnUnsent(
    stub: Stub,
    text: string,
    review: ReviewState | null,
): Promise<void> {
    const today = await ankiDayOrNull();
    notify("warn", text, {
        stats: stubStats(stub, { before: review }, today),
    });
}

/**
 * Whether this live answer repeats one already sent: Bunpro's page can report
 * an answer twice. Not asked for an answer that came with Bunpro's state, or a
 * lesson's. An Again is only checked on a relearning card: a review card has no
 * open attempt, and a learning card's Agains include the lesson's write-up,
 * which Bunpro doesn't count as a miss. A failed read doesn't hold up the
 * answer. `read` is Bunpro's review if it was asked for (null if it couldn't
 * be had), so the Log needn't ask again.
 */
async function isRepeat(
    stub: Stub,
    stored: StoredAnswer,
): Promise<{ repeat: boolean; read?: ReviewState | null }> {
    const { grade, review, lesson, fromLesson } = stored;
    if (review || lesson || fromLesson || !stub.item) return { repeat: false };
    if (grade === 3 ? !stub.counts : stub.cardType !== 3)
        return { repeat: false };
    let read: ReviewState | null = null;
    try {
        const reviews = await fetchReviewsFor([stub.item]);
        read = reviews.find((r) => r.id === stored.reviewId) ?? null;
        if (!read) return { repeat: false, read };
        const repeat =
            grade === 3
                ? isCounted(stub, read)
                : await hasEveryMiss(stub, read);
        return { repeat, read };
    } catch (error) {
        console.warn("[bunpro-fsrs] couldn't check for a repeat", error);
        return { repeat: false, read };
    }
}

/**
 * Bunpro counts a correct answer before the page reports it, so a new one
 * leaves its count unlike the stub's.
 */
function isCounted(stub: Stub, now: ReviewState): boolean {
    return now.timesStudied === stub.counts?.studied;
}

/**
 * Whether Anki has an Again for each miss Bunpro holds for the open attempt.
 * With none held (the wrap-up was passed before a waiting Again was sent) there
 * is no telling.
 */
async function hasEveryMiss(stub: Stub, now: ReviewState): Promise<boolean> {
    if (now.pendingMisses === 0) return false;
    // A reset on Bunpro clears its misses, but Anki's earlier Agains stay.
    const rows = await reviewRows(stub.cardId);
    return now.pendingMisses <= answersSince(rows, now.startedAt ?? 0).open;
}

/**
 * Bunpro's review of a waiting answer. Null if it can't be had: that doesn't
 * hold up the answers (see liveCounts and recordDropped).
 */
async function reviewOf(
    stub: Stub,
    reviewId: number,
): Promise<ReviewState | null> {
    if (!stub.item) return null;
    try {
        const reviews = await fetchReviewsFor([stub.item]);
        return reviews.find((r) => r.id === reviewId) ?? null;
    } catch (error) {
        console.warn("[bunpro-fsrs] couldn't read the answer's review", error);
        return null;
    }
}

/**
 * Records Bunpro's counts for an answer a blocked stub didn't take, so syncing
 * doesn't find it again as one given elsewhere. Without Bunpro's state for the
 * answer (one given here), they are read, and recorded only for a Good that is
 * the one answer they are ahead of the stub's by: any other is for syncing to
 * tell. Bunpro counts a miss only with its wrap-up, so an Again never is.
 * Returns Bunpro's state as far as it was known or read.
 */
async function recordDropped(
    stub: Stub,
    { reviewId, grade, review }: Answer,
): Promise<ReviewState | null> {
    if (review) {
        await writeCounts(stub.noteId, countsOf(review));
        return review;
    }
    if (grade === 1) return null;
    const now = await reviewOf(stub, reviewId);
    if (now && stub.counts && now.timesStudied === stub.counts.studied + 1)
        await writeCounts(stub.noteId, countsOf(now));
    return now;
}

/** The card before an answer, for the Log; null if it can't be read, which holds nothing up. */
const cardBefore = (cardId: number): Promise<CardStats | null> =>
    cardState(cardId).catch((error: unknown) => {
        console.warn("[bunpro-fsrs] couldn't read the answer's card", error);
        return null;
    });

/** Sends one waiting answer to its stub. */
async function forward(
    stored: StoredAnswer,
    run: Run,
    last: boolean,
): Promise<Outcome> {
    const link = loadLink();
    if (!link) return "done";
    // Another account's answers don't belong to these stubs; this account's
    // wait until it's signed in again.
    if (await pausedForAccount(link, (text) => notify("warn", text)))
        return "stop";
    const { grade } = stored;
    try {
        let stub = await findStubByReviewId(link, stored.reviewId);
        if (stored.lesson) {
            run.lesson = stored.lesson;
            // A new lesson may get its stub now, if its type is switched on.
            const made =
                !stub &&
                (await bridgeLesson(link, stored.reviewId, stored.lesson));
            if (made) {
                run.review = made.review;
                stub =
                    made.stub ??
                    (await findStubByReviewId(link, stored.reviewId));
            }
        }
        // Not bridged: nothing to send the answer to.
        if (!stub) return "done";
        if (stub.newer) {
            // Kept, like a refused answer, in case the script is updated in time.
            const why =
                "its stub was written by a newer version of this script; update the script";
            const known = stored.review ?? run.review ?? null;
            await warnOnce(stored, stub, why, known);
            return "hold";
        }
        if ((stored.lesson || stored.fromLesson) && run.review === undefined)
            run.review = await reviewOf(stub, stored.reviewId);
        // Whether this Good closes misses; null if an earlier send did it, so
        // that only the review log can tell.
        let passed: boolean | null = null;
        // The card just before the send; unknown if an earlier one took it.
        let before: CardStats | null = null;
        // Bunpro's review if the repeat check asked for it (see isRepeat).
        let read: ReviewState | null | undefined;
        // An earlier send of this answer may have reached Anki after all.
        if (!(await recoverSending(stub, answerKey(stored)))) {
            // After recoverSending: the stub's counts include an earlier send.
            const checked = await isRepeat(stub, stored);
            read = checked.read;
            if (checked.repeat) {
                console.info(
                    `[bunpro-fsrs] ${stub.name}: Bunpro counted no new answer, so a repeated ${grade === 3 ? "Good" : "Again"} wasn't sent to Anki.`,
                );
                // It was to end the run: the answer before it does instead.
                if (last && run.sent) await follow(stub, run.sent);
                return "done";
            }
            const answer: Answer = {
                kind: "answer",
                ...stored,
                ...(stored.review || !run.review ? {} : { review: run.review }),
            };
            // Read before the Good is sent. A lesson's Good isn't a wrap-up's.
            passed =
                grade === 3 &&
                !stored.fromLesson &&
                (await openMisses(stub.cardId)) > 0;
            before = await cardBefore(stub.cardId);
            const applied = await applyToStub(stub, answer, passed, () =>
                deleteAnswer(stored),
            );
            if (applied.kind === "refused") {
                const known = answer.review ?? read ?? null;
                if (applied.blocked) {
                    const recorded = await recordDropped(stub, answer);
                    await warnUnsent(
                        stub,
                        blockedEntry(stub.name, grade, applied.blocked),
                        known ?? recorded,
                    );
                    return "done";
                }
                const why =
                    "Anki refused it (card open in Anki's reviewer?); it will be retried";
                await warnOnce(stored, stub, why, known);
                return "hold";
            }
        }
        ankiProblemTold = false;
        markSynced();
        warned.delete(answerKey(stored));
        // Bunpro's state, asked for only if nothing here has it yet.
        let review = stored.review ?? (read === undefined ? run.review : read);
        if (review === undefined)
            review = await reviewOf(stub, stored.reviewId);
        // Read now, while the card is as this answer left it.
        const state = await tellAnswer(stub, stored, passed, before, review);
        run.sent = { stored, state, review };
        await tellLeftOut(stub, stored);
        if (last) await follow(stub, run.sent);
        return "done";
    } catch (error) {
        // Every flush meets the same problem until it's solved: told once.
        if (!ankiProblemTold) {
            ankiProblemTold = true;
            notify(
                "error",
                error instanceof AnkiError
                    ? `Answer not sent to Anki yet: ${error.message} It will be retried.`
                    : `Answer not sent to Anki yet: ${String(error)}`,
            );
        }
        return "stop";
    }
}

/** Logs the answer Anki took; the card as it left it, or null if it can't be read. */
async function tellAnswer(
    stub: Stub,
    stored: StoredAnswer,
    passed: boolean | null,
    before: CardStats | null,
    review: ReviewState | null,
): Promise<Sent["state"]> {
    const { grade } = stored;
    let state: CardStats | null = null;
    const stats = () =>
        itemStats(
            stub.item,
            stub.reviewId,
            // Bunpro's state already counts the answer.
            { before: null, after: review },
            { before, after: state },
        );
    try {
        state = await cardState(stub.cardId);
        const closed =
            passed ??
            (grade === 3 && (await reviewEases(stub.cardId)).at(-2) === 1);
        const reason = answerReason(stored, closed);
        const text = answerEntry(stub.name, grade, state, reason);
        notify("ok", text, { stats: stats() });
        return state;
    } catch (error) {
        // The answer is in Anki; only the card's state is unknown.
        const reason = answerReason(stored, passed ?? false);
        const text = answerEntry(stub.name, grade, { error }, reason);
        notify("error", text, { stats: stats() });
        return null;
    }
}

/** Tells what the switches left out of a group 1.0.x found by syncing. */
async function tellLeftOut(
    stub: Stub,
    { found, review }: StoredAnswer,
): Promise<void> {
    if (!found?.sources || !review) return;
    for (const notice of leftOut(found.sources, review, stub.name)) {
        const { kind, text, recover } = noticeReport(stub.name, notice);
        const today = await ankiDayOrNull();
        const stats = stubStats(stub, { before: review }, today);
        notify(kind, text, { recover, stats });
    }
}

/** Moves the Bunpro item to Anki's new date after the run's answers. */
const follow = (stub: Stub, { stored, state, review }: Sent) =>
    followAnki(stub, stored.reviewId, stored.grade === 3, state, review);

type Applied =
    /** Anki didn't take the answer; `blocked` says why if the stub is suspended or buried. */
    | { kind: "refused"; blocked: ReturnType<typeof blockedBy> }
    | { kind: "applied" };

/**
 * The counts after an answer given here, when Bunpro's state isn't known. Bunpro
 * counts a miss only with its wrap-up (nothing changes before): then one
 * answer, and one wrong answer however many misses came first. So an Again
 * changes nothing, and a Good adds one answer, a wrong one if it `passed` a
 * wrap-up (Anki held Agains for the attempt). Null if the stub has no counts.
 *
 * A lesson starts Bunpro's counts from 0, and its misses aren't held against
 * you, though Anki has Agains for them: after its Good they are 1/0. Not added
 * to the stub's, which may have the lesson already (from an earlier flush).
 */
function liveCounts(
    stub: Stub,
    { grade, fromLesson }: Answer,
    passed: boolean,
): Stub["counts"] {
    if (!stub.counts || grade === 1) return stub.counts;
    if (fromLesson) return { studied: 1, misses: 0 };
    return {
        studied: stub.counts.studied + 1,
        misses: stub.counts.misses + (passed ? 1 : 0),
    };
}

/**
 * Gives the stub the answer's grade (Again = 1, Good = 3) and records the
 * counts it brings Bunpro to. Throws only before Anki has taken the answer:
 * once it has, nothing may send it again (a marker records the send until its
 * counts are written).
 *
 * - `passed`: whether this Good closes Agains Anki holds.
 * - `onTaken`: called as soon as Anki has taken the answer.
 * - Bunpro's `review`, if known: its counts are exact. Otherwise the stub's
 *   counts follow Bunpro's own counting (see liveCounts), so that they don't
 *   get ahead of Bunpro's: after a reset on Bunpro, syncing would take that
 *   for another.
 */
async function applyToStub(
    stub: Stub,
    answer: Answer,
    passed: boolean,
    onTaken: () => Promise<void>,
): Promise<Applied> {
    const { grade, review } = answer;
    const counts = review ? countsOf(review) : liveCounts(stub, answer, passed);
    // Before Anki hears anything, so a send cut short can be picked up again.
    await saveSending(stub.cardId, {
        at: Date.now(),
        grade,
        counts,
        answerKey: answerKey(answer),
    });
    if (!(await answerStub(stub.cardId, grade))) {
        await deleteSending(stub.cardId);
        return { kind: "refused", blocked: blockedBy(stub.queue) };
    }
    await onTaken();
    try {
        if (counts) await writeCounts(stub.noteId, counts);
        // Only now is the send settled: with the counts unwritten, syncing
        // would take the answer for one given elsewhere and send it again.
        await deleteSending(stub.cardId);
    } catch (error) {
        console.warn("[bunpro-fsrs] couldn't record Bunpro's counts", error);
    }
    return { kind: "applied" };
}
