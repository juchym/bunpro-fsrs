/**
 * Forwards Bunpro answers to the stubs in Anki: a miss is Again (the stub goes
 * into its one relearning step, like Bunpro's wrap-up), a correct answer is
 * Good (a wrap-up answer graduates the stub back to review).
 *
 * Answers go one at a time, in order, across all Bunpro tabs (a Web Lock:
 * the waiting answers are shared, so two tabs must not send the same one).
 * Each answer waits in Tampermonkey's storage from the moment it's captured
 * until Anki has it; if Anki can't take it (not running, or the card is open
 * in Anki's reviewer), it's retried with the next answer, page load or sync
 * (every minute). A suspended or buried stub's answer is dropped with a
 * warning, so it can't hold up the others.
 *
 * `applyToStub` is the one path from a Bunpro answer to Anki and back (also
 * used by syncing for answers given elsewhere): it answers the stub, re-parks
 * the item and records Bunpro's counts. `afterAnswers` runs syncing under the
 * same lock, after the waiting answers.
 */
import { AnkiError } from "@/anki/connect";
import {
    blockedBy,
    countsOf,
    findStubByReviewId,
    type Stub,
    writeCounts,
} from "@/anki/stubs";
import { pausedForAccount } from "@/bunpro/account";
import type { BunproAnswer } from "@/bunpro/answers";
import type { ReviewState } from "@/bunpro/items";

import { bridgeLesson, takeLesson } from "./autoBridge";
import type { Answer } from "./events";
import { followAnki } from "./repark";
import { giveGrades, recoverSending } from "./sending";
import {
    adoptLegacyAnswers,
    answerKey,
    deleteAnswer,
    deleteSending,
    loadAnswers,
    loadLink,
    saveAnswer,
    saveSending,
    type StoredAnswer,
} from "@/storage";
import { notify } from "@/ui/notice";
import { plural } from "@/util";

/** Older pending answers are dropped: Anki would date them now, not when given. */
const PENDING_MAX_AGE_MS = 24 * 3600 * 1000;

let chain: Promise<void> = Promise.resolve();

const LOCK_NAME = "bunpro-fsrs-forward";

/**
 * Another tab's writes reach this tab's copy of Tampermonkey's storage a few
 * ms after the lock passes to it (measured in Zen on 2026-12-15: always stale
 * at first, fresh after 1-7 ms; with 100 ms, never stale in 79 handoffs).
 * Without the wait, a marker left by a tab closing mid-send goes unseen.
 */
const STORAGE_SETTLE_MS = 100;

/** Runs `task` while no other Bunpro tab is forwarding answers. */
async function exclusive<T>(task: () => Promise<T>): Promise<T> {
    // Web Locks are per origin, so every bunpro.jp tab shares this one.
    if (!("locks" in navigator)) return task();
    // Set inside the callback, which TypeScript doesn't follow.
    let ran = false as boolean;
    try {
        return await navigator.locks.request(LOCK_NAME, async () => {
            ran = true;
            await new Promise((done) => setTimeout(done, STORAGE_SETTLE_MS));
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
function enqueue(task: () => Promise<unknown>): void {
    chain = chain
        .then(() => exclusive(task))
        .then(
            () => undefined,
            (error: unknown) => console.error(error),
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
 * elsewhere; and an answer survives the tab closing before it's sent.
 */
export function forwardAnswer(answer: BunproAnswer): void {
    if (!loadLink()) return;
    const lesson = takeLesson(answer.reviewId);
    saveAnswer({
        reviewId: answer.reviewId,
        grades: [answer.correct ? 3 : 1],
        at: answer.at,
        ...(lesson ? { lesson } : {}),
    });
    enqueue(flushPending);
}

/** Forwards waiting answers, oldest first, until one has to wait. */
async function flushPending(): Promise<void> {
    // A tab still running an older script version may have written the old list.
    adoptLegacyAnswers();
    const now = Date.now();
    const stale = loadAnswers().filter((a) => now - a.at > PENDING_MAX_AGE_MS);
    if (stale.length > 0) {
        notify(
            "warn",
            `Dropped ${plural(stale.length, "answer")} that couldn't reach Anki within a day.`,
        );
        for (const answer of stale) deleteAnswer(answer);
    }
    for (let next = loadAnswers().at(0); next; next = loadAnswers().at(0)) {
        if (!(await forward(next))) return;
        deleteAnswer(next);
    }
}

/** Sends one waiting answer to its stub; false if it should wait and be retried. */
async function forward(stored: StoredAnswer): Promise<boolean> {
    const link = loadLink();
    if (!link) return true;
    // Another account's answers don't belong to these stubs; this account's
    // wait until it's signed in again (up to the usual day).
    if (await pausedForAccount(link, (text) => notify("warn", text)))
        return false;
    const label = stored.grades.at(-1) === 3 ? "Good" : "Again";
    try {
        const stub = await findStubByReviewId(link, stored.reviewId);
        const { lesson, ...rest } = stored;
        const answer: Answer = {
            kind: "answer",
            ...rest,
            ...(lesson ? { lesson } : {}),
        };
        const onTaken = () => deleteAnswer(stored);
        if (!stub) {
            await handleAnswer(answer, null, onTaken);
            return true;
        }
        if (stub.newer) {
            // Kept, like a refused answer, in case the script is updated in time.
            notify(
                "warn",
                `${stub.name}: its bridge state was written by a newer version of this script, so ${label} wasn't sent. Update the script. Will retry.`,
            );
            return false;
        }
        // An earlier send of this answer may have reached Anki after all.
        if (await recoverSending(stub, answerKey(stored))) {
            // Anki has it: do what a send that went through would have.
            const result = await follow(
                stub,
                stored.reviewId,
                stored.grades.at(-1) === 3,
            );
            notify(
                result.followFailed ? "warn" : "ok",
                `${stub.name}: ${result.followed}`,
            );
            return true;
        }
        const result = await handleAnswer(answer, stub, onTaken);
        if (result.kind === "sent") return true;
        if (result.kind === "refused") {
            if (result.blocked) {
                notify(
                    "warn",
                    `${stub.name}: the stub is ${result.blocked} in Anki, so ${label} wasn't sent. Unsuspend or unbury it to keep it in step.`,
                );
                return true;
            }
            notify(
                "warn",
                `${stub.name}: Anki refused ${label} (card open in Anki's reviewer?). Will retry.`,
            );
            return false;
        }
        notify(
            result.followFailed ? "warn" : "ok",
            `${stub.name}: ${result.followed}`,
        );
        return true;
    } catch (error) {
        notify(
            "warn",
            error instanceof AnkiError
                ? `Answer not sent to Anki yet: ${error.message} It will be retried.`
                : `Answer not sent to Anki yet: ${String(error)}`,
        );
        return false;
    }
}

/** What happened to one answer (see handleAnswer); `Applied` is what Anki did with it. */
export type Handled =
    | Applied
    /** The item isn't bridged. */
    | { kind: "noStub" }
    /** The stub's counts record this answer or a later one: it went through already. */
    | { kind: "sent" };

/**
 * Carries one answer to its stub, whether heard here (stored, `onTaken`
 * deletes it once Anki has it) or found by syncing (which has the stub in
 * hand and gives no `onTaken`). Whether a stub exists, and so whether a lesson
 * answer is bridged, is decided here, not when it's captured.
 */
export function handleAnswer(
    answer: Answer,
    stub: Stub,
    onTaken: () => void,
): Promise<Applied | { kind: "sent" }>;
export function handleAnswer(answer: Answer, stub: Stub): Promise<Applied>;
export function handleAnswer(
    answer: Answer,
    stub: Stub | null,
    onTaken: () => void,
): Promise<Handled>;
export async function handleAnswer(
    answer: Answer,
    stub: Stub | null,
    onTaken?: () => void,
): Promise<Handled> {
    // What a cut-short send of this answer leaves a marker for (sending.ts).
    const key =
        answer.at === undefined
            ? undefined
            : answerKey({ reviewId: answer.reviewId, at: answer.at });
    const sending = {
        ...(key ? { answerKey: key } : {}),
        ...(onTaken ? { onTaken } : {}),
    };
    if (!stub) {
        // Not bridged; a new lesson may get its stub now.
        const correct = answer.grades.at(-1) === 3;
        await bridgeLesson(answer.reviewId, correct, answer.lesson, sending);
        return { kind: "noStub" };
    }
    // The stub's counts record an answer captured then or later: this one
    // went through already (a tab closed, or another tab sent it before
    // the waiting list caught up).
    if (answer.at !== undefined && (stub.counts?.forwardedAt ?? 0) >= answer.at)
        return { kind: "sent" };
    return applyToStub(stub, answer.reviewId, answer.grades, {
        ...(answer.at === undefined ? {} : { capturedAt: answer.at }),
        ...(answer.review ? { review: answer.review } : {}),
        ...sending,
    });
}

export type Applied =
    /** Anki took none of the answers; `blocked` says why if the stub is suspended or buried. */
    | { kind: "refused"; blocked: string | null }
    | {
          kind: "applied";
          /** What happened on Bunpro (or why following failed). */
          followed: string;
          followFailed: boolean;
          /** Anki took only the first `taken` answers. */
          taken: number;
      };

/**
 * Gives the stub its answers (Again = 1, Good = 3, in order), records the
 * counts they bring Bunpro to, then moves the Bunpro item to Anki's new date.
 * Throws only before Anki has taken an answer: once it has, nothing may send
 * it again (a marker records the send until its counts are written).
 *
 * - `capturedAt`: when the answer was given in this browser, recorded with
 *   the counts right after Anki takes it.
 * - `onTaken`: called as soon as Anki has taken an answer.
 * - `answerKey`: the waiting answer this send is for; kept in the marker, so
 *   a retry knows the answer went through (sending.ts).
 * - `review`: Bunpro's state of the item, if known: its counts are exact.
 *   Otherwise the stub's counts go up by the answers sent; if that's more than
 *   Bunpro has (a miss counts only with its wrap-up), syncing adopts Bunpro's.
 *   Never less, so syncing can't take them for answers given elsewhere.
 */
export async function applyToStub(
    stub: Stub,
    reviewId: number,
    grades: readonly (1 | 3)[],
    options: {
        capturedAt?: number;
        answerKey?: string;
        onTaken?: () => void;
        review?: ReviewState;
    } = {},
): Promise<Applied> {
    const { capturedAt } = options;
    const countsAfter = (given: readonly (1 | 3)[]) => {
        const forwardedAt = capturedAt ?? stub.counts?.forwardedAt;
        return options.review
            ? { ...countsOf(options.review), forwardedAt }
            : stub.counts && {
                  studied: stub.counts.studied + given.length,
                  misses:
                      stub.counts.misses + given.filter((g) => g === 1).length,
                  forwardedAt,
              };
    };
    // Before Anki hears anything, so a send cut short can be picked up again.
    saveSending(stub.cardId, {
        at: Date.now(),
        grades: [...grades],
        counts: countsAfter(grades),
        ...(options.answerKey ? { answerKey: options.answerKey } : {}),
    });
    const taken = await giveGrades(stub.cardId, grades, options.onTaken);
    if (taken === 0) {
        deleteSending(stub.cardId);
        return { kind: "refused", blocked: blockedBy(stub.queue) };
    }

    const sent = grades.slice(0, taken);
    try {
        const counts = countsAfter(sent);
        if (counts) await writeCounts(stub.noteId, counts);
        // Only now is the send settled: with the counts unwritten, syncing
        // would take the answers for ones given elsewhere and send them again.
        deleteSending(stub.cardId);
    } catch (error) {
        console.warn("[bunpro-fsrs] couldn't record Bunpro's counts", error);
    }

    const followed = await follow(stub, reviewId, sent[taken - 1] === 3);
    return { kind: "applied", ...followed, taken };
}

/** Moves the Bunpro item to Anki's new date after an answer; what happened, or why it failed. */
async function follow(
    stub: Stub,
    reviewId: number,
    correct: boolean,
): Promise<{ followed: string; followFailed: boolean }> {
    const label = correct ? "Good" : "Again";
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
