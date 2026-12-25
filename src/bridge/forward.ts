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
 * `applyToStub` answers the stub and records Bunpro's counts. The Bunpro item
 * follows Anki (is re-parked) and the user is told once for the waiting answers
 * of a review: after its last one. Each answer gets a notice of its own.
 * `afterAnswers` runs syncing under the same lock, after the waiting answers,
 * and `underLock` anything else that must not overlap them (bridging).
 */
import { AnkiError } from "@/anki/connect";
import {
    answerStub,
    answersSince,
    blockedBy,
    countsOf,
    findStubByReviewId,
    openMisses,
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
import { foundNotices, told, wrapupNotice } from "./foundNotices";
import { describeAnswer, followAnki } from "./repark";
import { recoverSending } from "./sending";
import {
    adoptLegacyAnswers,
    answerKey,
    deleteAnswer,
    deleteSending,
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

/** What the waiting answers of one review did so far in a flush: what its notice tells. */
interface Run {
    /** The grades Anki took. */
    grades: (1 | 3)[];
    /** The notices of the answers Anki took before the last, not told yet. */
    lines: { text: string; failed: boolean }[];
    /** The answer of the last of those lines, and what it was called. */
    untold?: { stored: StoredAnswer; label: string };
    /** The lesson, once the answer carrying it was met. */
    lesson?: Lesson;
    /** Whether this lesson made the stub. */
    bridged?: boolean;
    /**
     * Bunpro's state for the lesson's answers, whose counts are recorded; null
     * if it couldn't be had. Read once a run, also if the lesson's first
     * answers went in an earlier one.
     */
    review?: ReviewState | null;
    /** The misses given elsewhere that were queued from the review page's list. */
    wrapup?: { misses: number };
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
        // queue (found at the same moment), but each review's source is told and
        // followed once.
        const runs = new Map<number, Run>();
        try {
            await sendWaiting(runs);
        } finally {
            // A run cut off (held, stopped or failed) still tells the answers Anki
            // took; its source is told when its last answer is finally sent.
            for (const run of runs.values()) tellLines(run);
        }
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
        // The Bunpro item follows Anki, and the user is told, only after the
        // last waiting answer of the review: not after each of several.
        const last = waiting.every(
            (a) => a === next || a.reviewId !== next.reviewId,
        );
        const run = runs.get(next.reviewId) ?? { grades: [], lines: [] };
        runs.set(next.reviewId, run);
        const outcome = await forward(next, run, last);
        if (outcome === "stop") return;
        if (outcome === "hold") {
            held.add(next.reviewId);
            continue;
        }
        await deleteAnswer(next);
        if (last) {
            // Normally told already; not if the last answer wasn't sent (its
            // stub is gone or blocked now).
            tellLines(run);
            runs.delete(next.reviewId);
        }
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
function warnOnce(stored: StoredAnswer, text: string): void {
    const key = answerKey(stored);
    if (warned.get(key) === text) return;
    warned.set(key, text);
    notify("warn", text);
}

/**
 * Whether this live answer repeats one already sent: Bunpro's page can report
 * an answer twice. Not asked for an answer that came with Bunpro's state, or a
 * lesson's. An Again is only checked on a relearning card: a review card has no
 * open attempt, and a learning card's Agains include the lesson's write-up,
 * which Bunpro doesn't count as a miss. A failed read doesn't hold up the
 * answer.
 */
async function isRepeat(stub: Stub, stored: StoredAnswer): Promise<boolean> {
    const { grade, review, lesson, fromLesson } = stored;
    if (review || lesson || fromLesson || !stub.item) return false;
    if (grade === 3 ? !stub.counts : stub.cardType !== 3) return false;
    try {
        const reviews = await fetchReviewsFor([stub.item]);
        const now = reviews.find((r) => r.id === stored.reviewId);
        if (!now) return false;
        return grade === 3
            ? isCounted(stub, now)
            : await hasEveryMiss(stub, now);
    } catch (error) {
        console.warn("[bunpro-fsrs] couldn't check for a repeat", error);
        return false;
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
 */
async function recordDropped(
    stub: Stub,
    { reviewId, grade, review }: Answer,
): Promise<void> {
    if (review) return writeCounts(stub.noteId, countsOf(review));
    if (grade === 1) return;
    const now = await reviewOf(stub, reviewId);
    if (now && stub.counts && now.timesStudied === stub.counts.studied + 1)
        await writeCounts(stub.noteId, countsOf(now));
}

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
    const label = stored.grade === 3 ? "Good" : "Again";
    try {
        let stub = await findStubByReviewId(link, stored.reviewId);
        if (stored.lesson) {
            run.lesson = stored.lesson;
            // A new lesson may get its stub now, if its type is switched on.
            const review =
                !stub &&
                (await bridgeLesson(link, stored.reviewId, stored.lesson));
            if (review) {
                run.review = review;
                run.bridged = true;
                stub = await findStubByReviewId(link, stored.reviewId);
            }
        }
        // Not bridged: nothing to send the answer to.
        if (!stub) return "done";
        if (stub.newer) {
            // Kept, like a refused answer, in case the script is updated in time.
            warnOnce(
                stored,
                `${stub.name}: its bridge state was written by a newer version of this script, so ${label} wasn't sent. Update the script. Will retry.`,
            );
            return "hold";
        }
        if ((stored.lesson || stored.fromLesson) && run.review === undefined)
            run.review = await reviewOf(stub, stored.reviewId);
        // An earlier send of this answer may have reached Anki after all.
        if (!(await recoverSending(stub, answerKey(stored)))) {
            // After recoverSending: the stub's counts include an earlier send.
            if (await isRepeat(stub, stored)) {
                console.info(
                    `[bunpro-fsrs] ${stub.name}: Bunpro counted no new answer, so a repeated ${label} wasn't sent to Anki.`,
                );
                // It was to end the run: the answer before it does instead.
                if (last && run.untold) {
                    run.lines.pop();
                    const { stored: sent, label } = run.untold;
                    await tell(stub, sent, run, label);
                }
                return "done";
            }
            const answer: Answer = {
                kind: "answer",
                ...stored,
                ...(stored.review || !run.review ? {} : { review: run.review }),
            };
            const applied = await applyToStub(stub, answer, () =>
                deleteAnswer(stored),
            );
            if (applied.kind === "refused") {
                if (applied.blocked) {
                    await recordDropped(stub, answer);
                    notify(
                        "warn",
                        `${stub.name}: the stub is ${applied.blocked} in Anki, so ${label} wasn't sent. Unsuspend or unbury it to keep it in step.`,
                    );
                    return "done";
                }
                warnOnce(
                    stored,
                    `${stub.name}: Anki refused ${label} (card open in Anki's reviewer?). Will retry.`,
                );
                return "hold";
            }
        }
        ankiProblemTold = false;
        markSynced();
        warned.delete(answerKey(stored));
        if (stored.wrapup) run.wrapup = stored.wrapup;
        const sent = sentLabel(run, label);
        run.grades.push(stored.grade);
        // Read now, while the card is as this answer left it.
        if (last) await tell(stub, stored, run, sent);
        else {
            run.lines.push(await lineOf(stub, sent));
            run.untold = { stored, label: sent };
        }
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

/**
 * How the answer being sent is told: a lesson's first answer is the write-up's
 * Again, then come its quiz misses; the rest are named by their grade.
 */
function sentLabel({ lesson, grades }: Run, label: string): string {
    if (lesson && grades.length === 0) return "Again (write-up)";
    if (lesson && grades.length <= lesson.misses) return "Again (miss)";
    return label;
}

/** The notice of an answer that isn't its run's last: what it did to the card, without following on Bunpro. */
async function lineOf(
    stub: Stub,
    label: string,
): Promise<Run["lines"][number]> {
    try {
        return {
            text: `${stub.name}: ${await describeAnswer(stub.cardId, label)}`,
            failed: false,
        };
    } catch (error) {
        // The answer is in Anki; only its telling failed.
        return {
            text: `${stub.name}: ${label} sent to Anki, but couldn't read the card: ${String(error)}`,
            failed: true,
        };
    }
}

/** Tells the answers of the run that haven't been told, once each. */
function tellLines(run: Run): void {
    for (const { text, failed } of run.lines.splice(0))
        notify(failed ? "error" : "ok", text);
}

/**
 * Tells what a run did, by where it came from: given here, found by syncing,
 * or a lesson; then each answer Anki took, in order. The last answer follows
 * on Bunpro, and its notice ends the run's.
 */
async function tell(
    stub: Stub,
    last: StoredAnswer,
    run: Run,
    sent: string,
): Promise<void> {
    const correct = last.grade === 3;
    if (run.bridged) {
        notify("ok", `${stub.name}: new lesson bridged.`);
    } else if (run.wrapup) {
        notify("ok", `${stub.name}: ${wrapupNotice(run.wrapup.misses, true)}`);
    } else if (last.found?.sources) {
        for (const { text, recover } of foundNotices(
            last.found.sources,
            last.review,
            stub.name,
        ))
            notify("ok", `${stub.name}: ${text}`, recover);
    } else if (last.found) {
        // Stored before the sources were kept: told by its totals.
        const { fromHistory, skipped = 0 } = last.found;
        // What was left out (a switch is off) isn't told as sent.
        const answered = last.found.answered - skipped;
        // Answers Bunpro's history doesn't reach are known by the totals only.
        const older = answered - fromHistory;
        const collapsed = older > 1;
        // Without history a miss is Again, then Good for its wrap-up.
        const given =
            run.grades.length > 1
                ? "a miss: Again, then Good for its wrap-up"
                : sent;
        const how =
            fromHistory === 0
                ? `${collapsed ? " as one" : ""} (${given})${collapsed ? ": their order is unknown" : ""}`
                : ` (${told(run.grades)})${collapsed ? `; the oldest ${older} of them as one, their order is unknown` : ""}`;
        notify(
            collapsed ? "warn" : "ok",
            `${stub.name}: ${answered === 1 ? "an answer" : `${answered} answers`} from another device sent to Anki${how}${skipped > 0 ? `; ${skipped} not sent (turned off in Experiments)` : ""}.`,
        );
    }
    tellLines(run);
    const { followed, followFailed } = await follow(
        stub,
        last.reviewId,
        sent,
        correct,
    );
    tellFollowed(stub, followed, followFailed);
}

/** Tells how the Bunpro item followed Anki: a notice of its own. */
function tellFollowed(stub: Stub, followed: string, failed: boolean): void {
    notify(failed ? "error" : "ok", `${stub.name}: ${followed}`);
}

type Applied =
    /** Anki didn't take the answer; `blocked` says why if the stub is suspended or buried. */
    { kind: "refused"; blocked: string | null } | { kind: "applied" };

/**
 * The counts after an answer given here, when Bunpro's state isn't known. Bunpro
 * counts a miss only with its wrap-up (nothing changes before): then one
 * answer, and one wrong answer however many misses came first. So an Again
 * changes nothing, and a Good adds one answer, a wrong one if Anki holds Agains
 * for the attempt (read before the Good is sent). Null if the stub has no
 * counts.
 *
 * A lesson starts Bunpro's counts from 0, and its misses aren't held against
 * you, though Anki has Agains for them: after its Good they are 1/0. Not added
 * to the stub's, which may have the lesson already (from an earlier flush).
 */
async function liveCounts(
    stub: Stub,
    { grade, fromLesson }: Answer,
): Promise<Stub["counts"]> {
    if (!stub.counts || grade === 1) return stub.counts;
    if (fromLesson) return { studied: 1, misses: 0 };
    const missed = (await openMisses(stub.cardId)) > 0;
    return {
        studied: stub.counts.studied + 1,
        misses: stub.counts.misses + (missed ? 1 : 0),
    };
}

/**
 * Gives the stub the answer's grade (Again = 1, Good = 3) and records the
 * counts it brings Bunpro to. Throws only before Anki has taken the answer:
 * once it has, nothing may send it again (a marker records the send until its
 * counts are written).
 *
 * - `onTaken`: called as soon as Anki has taken the answer.
 * - Bunpro's `review`, if known: its counts are exact. Otherwise the stub's
 *   counts follow Bunpro's own counting (see liveCounts), so that they don't
 *   get ahead of Bunpro's: after a reset on Bunpro, syncing would take that
 *   for another.
 */
async function applyToStub(
    stub: Stub,
    answer: Answer,
    onTaken: () => Promise<void>,
): Promise<Applied> {
    const { grade, review } = answer;
    const counts = review ? countsOf(review) : await liveCounts(stub, answer);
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

/** Moves the Bunpro item to Anki's new date after an answer; what happened, or why it failed. */
async function follow(
    stub: Stub,
    reviewId: number,
    label: string,
    correct: boolean,
): Promise<{ followed: string; followFailed: boolean }> {
    try {
        return {
            followed: await followAnki(stub, reviewId, label, correct),
            followFailed: false,
        };
    } catch (error) {
        return {
            followed: `${label} sent to Anki, but couldn't follow it on Bunpro: ${String(error)}`,
            followFailed: true,
        };
    }
}
