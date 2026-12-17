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
 * of a review: after its last one. `afterAnswers` runs syncing under
 * the same lock, after the waiting answers.
 */
import { AnkiError } from "@/anki/connect";
import {
    answerStub,
    blockedBy,
    countsOf,
    findStubByReviewId,
    openMisses,
    type Stub,
    writeCounts,
} from "@/anki/stubs";
import { pausedForAccount } from "@/bunpro/account";
import type { BunproAnswer } from "@/bunpro/answers";
import type { ReviewState } from "@/bunpro/items";

import { QueueStorageError } from "@/queueDb";

import { bridgeLesson, lessonAnswers, takeLesson } from "./autoBridge";
import type { Answer } from "./events";
import { followAnki } from "./repark";
import { recoverSending } from "./sending";
import {
    adoptLegacyAnswers,
    answerKey,
    deleteAnswer,
    deleteSending,
    type FoundPart,
    type Lesson,
    loadAnswers,
    loadLink,
    saveAnswersAndEndFlight,
    saveSending,
    type StoredAnswer,
} from "@/storage";
import { notify } from "@/ui/notice";
import { messageOf, plural } from "@/util";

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
                    notify("warn", error.message);
                else console.error(error);
            },
        );
}

/**
 * Runs `task` under the lock once waiting answers are sent (as far as they
 * can be), so syncing never works from a stub an answer hasn't reached yet.
 */
export function afterAnswers<T>(task: () => Promise<T>): Promise<T> {
    const run = chain.then(() =>
        exclusive(async () => {
            await flushPending();
            return task();
        }),
    );
    chain = run.then(
        () => undefined,
        () => undefined,
    );
    return run;
}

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
            notify("warn", messageOf(error));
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
    /** The lesson, once its stub was made. */
    lesson?: Lesson;
    /** Bunpro's state when the stub was made: the counts of the lesson's answers. */
    review?: ReviewState;
    /** The misses given elsewhere that were queued from the review page's list. */
    wrapup?: { misses: number };
}

/**
 * Forwards waiting answers. Each review's answers are a queue of their own,
 * sent in order: one that has to wait holds up only its review's later
 * answers. A problem for every answer (Anki unreachable, another Bunpro
 * account) ends the flush. Call it under the lock (afterAnswers).
 */
export async function flushPending(): Promise<void> {
    // A tab still running an older script version may have written the old list.
    await adoptLegacyAnswers();
    // One run per review: answers of several reviews may be interleaved in the
    // queue (found at the same moment), but each review is told and followed once.
    const runs = new Map<number, Run>();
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
        const run = runs.get(next.reviewId) ?? { grades: [] };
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
        if (!stub && stored.lesson) {
            // A new lesson may get its stub now, if its type is switched on.
            const review = await bridgeLesson(
                link,
                stored.reviewId,
                stored.lesson,
            );
            if (review) {
                run.lesson = stored.lesson;
                run.review = review;
                stub = await findStubByReviewId(link, stored.reviewId);
            }
        }
        // Not bridged: nothing to send the answer to.
        if (!stub) return "done";
        if (stub.newer) {
            // Kept, like a refused answer, in case the script is updated in time.
            notify(
                "warn",
                `${stub.name}: its bridge state was written by a newer version of this script, so ${label} wasn't sent. Update the script. Will retry.`,
            );
            return "hold";
        }
        // An earlier send of this answer may have reached Anki after all.
        if (!(await recoverSending(stub, answerKey(stored)))) {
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
                    // So syncing doesn't find the answer again as one given elsewhere.
                    if (stored.review)
                        await writeCounts(stub.noteId, countsOf(stored.review));
                    notify(
                        "warn",
                        `${stub.name}: the stub is ${applied.blocked} in Anki, so ${label} wasn't sent. Unsuspend or unbury it to keep it in step.`,
                    );
                    return "done";
                }
                notify(
                    "warn",
                    `${stub.name}: Anki refused ${label} (card open in Anki's reviewer?). Will retry.`,
                );
                return "hold";
            }
        }
        if (stored.wrapup) run.wrapup = stored.wrapup;
        run.grades.push(stored.grade);
        if (last) await tell(stub, stored, run);
        return "done";
    } catch (error) {
        notify(
            "warn",
            error instanceof AnkiError
                ? `Answer not sent to Anki yet: ${error.message} It will be retried.`
                : `Answer not sent to Anki yet: ${String(error)}`,
        );
        return "stop";
    }
}

/** The grades of answers sent, as "Good; Again, Good": a miss is Again, then Good for its wrap-up. */
function told(grades: readonly (1 | 3)[]): string {
    const answers: string[] = [];
    for (let i = 0; i < grades.length; i++) {
        const miss = grades[i] === 1;
        answers.push(miss ? "Again, Good" : "Good");
        if (miss) i++;
    }
    return answers.join("; ");
}

type FoundSources = NonNullable<NonNullable<StoredAnswer["found"]>["sources"]>;

/** How many reviews a notice lists one by one; more are told as counts. */
const LISTED_REVIEWS = 3;

/** "2 Correct, 1 Missed": a zero part left out. */
function tally(correct: number, missed: number): string {
    return [
        correct > 0 ? `${correct} Correct` : "",
        missed > 0 ? `${missed} Missed` : "",
    ]
        .filter(Boolean)
        .join(", ");
}

/** Whether each review was correct, oldest first; from the grades if it wasn't stored (a miss is Again, then Good). */
function correctness({ reviews, grades }: FoundPart): boolean[] {
    if (reviews) return reviews;
    const flags: boolean[] = [];
    for (let i = 0; i < grades.length; i++) {
        const miss = grades[i] === 1;
        flags.push(!miss);
        if (miss) i++;
    }
    return flags;
}

/** What a source sent, as its own sentence; or, if its switch is off, that it was ignored. */
function outcome({ sent, grades }: FoundPart): string {
    return sent > 0
        ? `Sent ${plural(grades.length, "answer")} not yet in Anki (${told(grades)}).`
        : "Ignored: turned off in Experiments.";
}

/** One of Bunpro's history lists: its reviews, what that list loses, and what was done. */
function historyNotice(
    part: FoundPart,
    source: "last24h" | "lastSession",
): string {
    const n = part.sent || part.left;
    const flags = correctness(part);
    const reviews =
        flags.length > LISTED_REVIEWS
            ? tally(
                  flags.filter(Boolean).length,
                  flags.filter((c) => !c).length,
              )
            : flags.map((c) => (c ? "Correct" : "Missed")).join(", ");
    const what =
        source === "last24h" ? "the last 24 hours" : "the last session";
    const lost = `${n > 1 ? "their exact times" : "its exact time"} and repeated misses unknown`;
    return `${part.sent > 0 ? "Recovered" : "Detected"} ${plural(n, "review")} from ${what} (${reviews}); ${lost}. ${outcome(part)}`;
}

/**
 * The older answers (those the history doesn't reach), told by the totals
 * alone: how many of them were misses. Past 100 answers accuracy, a whole
 * percent, can't pin that count.
 */
function olderNotice(part: FoundPart, overHundred: boolean): string {
    const n = part.sent || part.left;
    const { missed } = part;
    const counts =
        missed === undefined ? "" : ` (${tally(n - missed, missed)})`;
    const lost = `${n > 1 ? "their times, order" : "its time"} and number of repeated misses unknown`;
    const caveat = overHundred
        ? " You've reviewed this over 100 times, so the Missed count may not be accurate."
        : "";
    return `${part.sent > 0 ? "Recovered" : "Detected"} ${plural(n, "review")} older than 24 hours${counts}; ${lost}.${caveat} ${outcome(part)}`;
}

/**
 * Tells answers found by syncing, one notice for each source (an Experiments
 * switch) that had any, whether sent or left out.
 */
function foundNotices(
    { last24h, lastSession, older }: FoundSources,
    review: ReviewState | undefined,
): string[] {
    const notices: string[] = [];
    for (const [source, part] of [
        ["last24h", last24h],
        ["lastSession", lastSession],
    ] as const) {
        if (part.sent > 0 || part.left > 0)
            notices.push(historyNotice(part, source));
    }
    if (older.sent > 0 || older.left > 0)
        notices.push(olderNotice(older, (review?.timesStudied ?? 0) > 100));
    return notices;
}

/** Misses given elsewhere that are still in wrap-up, each an Again. */
function wrapupNotice(misses: number): string {
    const lost = misses === 1 ? "its exact time" : "their exact times";
    const grades = Array<string>(misses).fill("Again").join(", ");
    return `Recovered ${plural(misses, "miss", "misses")} still in wrap-up on another device; ${lost} unknown. Sent ${plural(misses, "answer")} not yet in Anki (${grades}).`;
}

/** An answer's notice is its own event: shown even when it reads like one still up. */
const EACH = { repeat: true };

/**
 * Follows the last answer of a run on Bunpro, and tells the user what the run
 * did, by where it came from: given here, found by syncing, or a lesson.
 */
async function tell(stub: Stub, last: StoredAnswer, run: Run): Promise<void> {
    const correct = last.grade === 3;
    const label = correct ? "Good" : "Again";
    const { lesson } = run;
    const sent = lesson
        ? `Again (write-up) → ${lesson.misses > 0 ? `Again ×${lesson.misses} (misses) → ` : ""}${label}`
        : label;
    const { followed, followFailed } = await follow(
        stub,
        last.reviewId,
        sent,
        correct,
    );
    if (lesson) {
        notify(
            followFailed ? "warn" : "ok",
            `${stub.name}: new lesson bridged, ${followed}`,
            EACH,
        );
    } else if (run.wrapup) {
        notify("ok", `${stub.name}: ${wrapupNotice(run.wrapup.misses)}`, EACH);
        tellFollowed(stub, followed, followFailed);
    } else if (last.found?.sources) {
        for (const text of foundNotices(last.found.sources, last.review))
            notify("ok", `${stub.name}: ${text}`, EACH);
        tellFollowed(stub, followed, followFailed);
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
                : label;
        const how =
            fromHistory === 0
                ? `${collapsed ? " as one" : ""} (${given})${collapsed ? ": their order is unknown" : ""}`
                : ` (${told(run.grades)})${collapsed ? `; the oldest ${older} of them as one, their order is unknown` : ""}`;
        notify(
            collapsed || followFailed ? "warn" : "ok",
            `${stub.name}: ${answered === 1 ? "an answer" : `${answered} answers`} from another device sent to Anki${how}${skipped > 0 ? `; ${skipped} not sent (turned off in Experiments)` : ""}. ${followed}`,
            EACH,
        );
    } else {
        tellFollowed(stub, followed, followFailed);
    }
}

/** Tells how the Bunpro item followed Anki: a notice of its own. */
function tellFollowed(stub: Stub, followed: string, failed: boolean): void {
    notify(failed ? "warn" : "ok", `${stub.name}: ${followed}`, EACH);
}

type Applied =
    /** Anki didn't take the answer; `blocked` says why if the stub is suspended or buried. */
    { kind: "refused"; blocked: string | null } | { kind: "applied" };

/**
 * The counts after a live answer, when Bunpro's state isn't known. Bunpro
 * counts a miss only with its wrap-up (nothing changes before): then one
 * answer, and one wrong answer however many misses came first. So an Again
 * changes nothing, and a Good adds one answer, a wrong one if Anki holds Agains
 * for the attempt (read before the Good is sent). Null if the stub has no
 * counts.
 */
async function liveCounts(stub: Stub, grade: 1 | 3): Promise<Stub["counts"]> {
    if (!stub.counts || grade === 1) return stub.counts;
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
 *   counts follow Bunpro's own counting (see liveCounts), so they are never
 *   ahead of Bunpro's: syncing would take that for a reset on Bunpro.
 */
async function applyToStub(
    stub: Stub,
    answer: Answer,
    onTaken: () => Promise<void>,
): Promise<Applied> {
    const { grade, review } = answer;
    const counts = review ? countsOf(review) : await liveCounts(stub, grade);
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
