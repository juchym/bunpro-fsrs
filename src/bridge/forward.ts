/**
 * Forwards Bunpro answers to the stubs in Anki: a miss is Again (the stub goes
 * into its one relearning step, like Bunpro's wrap-up), a correct answer is
 * Good (a wrap-up answer graduates the stub back to review).
 *
 * Answers go one at a time, in order, across all Bunpro tabs (a Web Lock:
 * the waiting answers are shared, so two tabs must not send the same one).
 * Each answer waits in Tampermonkey's storage from the moment it's captured
 * until Anki has it; if Anki can't take it (not running, or the card is open
 * in Anki's reviewer), it's retried with the next answer or page load. A suspended or buried stub's answer is dropped with a warning, so
 * it can't hold up the others.
 *
 * `applyToStub` is the one path from a Bunpro answer to Anki and back (also
 * used by syncing for answers given elsewhere): it answers the stub, re-parks
 * the item and records Bunpro's counts. `afterAnswers` runs syncing under the
 * same lock, after the waiting answers.
 */
import { AnkiError } from "@/anki/connect";
import {
    answerStub,
    blockedBy,
    type BunproCounts,
    countsOf,
    findStubByReviewId,
    hasCountsField,
    writeCounts,
} from "@/anki/stubs";
import { pausedForAccount } from "@/bunpro/account";
import type { BunproAnswer } from "@/bunpro/answers";
import type { ReviewState } from "@/bunpro/items";

import { bridgeLesson, takeLesson } from "./autoBridge";
import { followAnki } from "./repark";
import {
    loadLink,
    loadPending,
    type PendingAnswer,
    savePending,
} from "@/storage";
import { notify } from "@/ui/notice";

/** Older pending answers are dropped: Anki would date them now, not when given. */
const PENDING_MAX_AGE_MS = 24 * 3600 * 1000;

let chain: Promise<void> = Promise.resolve();

const LOCK_NAME = "bunpro-fsrs-forward";

/** Runs `task` while no other Bunpro tab is forwarding answers. */
async function exclusive<T>(task: () => Promise<T>): Promise<T> {
    // Web Locks are per origin, so every bunpro.jp tab shares this one.
    if (!("locks" in navigator)) return task();
    let ran = false;
    try {
        return await navigator.locks.request(LOCK_NAME, () => {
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
    savePending([
        ...loadPending(),
        {
            reviewId: answer.reviewId,
            correct: answer.correct,
            at: answer.at,
            ...(lesson ? { lesson } : {}),
        },
    ]);
    enqueue(flushPending);
}

export function retryPending(): void {
    enqueue(flushPending);
}

const same = (a: PendingAnswer, b: PendingAnswer) =>
    a.reviewId === b.reviewId && a.at === b.at && a.correct === b.correct;

/** Removes one answer from the stored list, re-read (others may have been added meanwhile). */
function unqueue(answer: PendingAnswer) {
    const pending = loadPending();
    const index = pending.findIndex((p) => same(p, answer));
    if (index >= 0) savePending(pending.filter((_, i) => i !== index));
}

/** Forwards waiting answers, oldest first; false if some still can't go through. */
async function flushPending(): Promise<boolean> {
    const now = Date.now();
    const stale = loadPending().filter((p) => now - p.at > PENDING_MAX_AGE_MS);
    if (stale.length > 0) {
        notify(
            "warn",
            `Dropped ${stale.length} answer${stale.length === 1 ? "" : "s"} that couldn't reach Anki within a day.`,
        );
        for (const answer of stale) unqueue(answer);
    }
    for (let next = loadPending()[0]; next; next = loadPending()[0]) {
        if (!(await forward(next))) return false;
        unqueue(next);
    }
    return true;
}

/** Sends one answer to its stub; false if it should wait and be retried. */
async function forward(answer: PendingAnswer): Promise<boolean> {
    const link = loadLink();
    if (!link) return true;
    // Another account's answers don't belong to these stubs; this account's
    // wait until it's signed in again (up to the usual day).
    if (await pausedForAccount(link, (text) => notify("warn", text)))
        return false;
    const label = answer.correct ? "Good" : "Again";
    let stub: Awaited<ReturnType<typeof findStubByReviewId>> = null;
    try {
        stub = await findStubByReviewId(link, answer.reviewId);
        if (!stub) {
            // Not bridged; a new lesson may get its stub now.
            await bridgeLesson(answer.reviewId, answer.correct, answer.lesson);
            return true;
        }
        const result = await applyToStub(
            stub,
            answer.reviewId,
            [answer.correct ? 3 : 1],
            { capturedAt: answer.at, onTaken: () => unqueue(answer) },
        );
        if (result.kind === "already") return true;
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

/** A stub to answer, and the Bunpro item it stands for. */
export interface StubRef {
    name: string;
    cardId: number;
    noteId: number;
    /** Anki's queue when looked up (for why an answer was refused). */
    queue: number;
    reviewableType: string;
    reviewableId: number;
    /** Bunpro's counts as last recorded on the stub; null if never. */
    counts: BunproCounts | null;
}

export type Applied =
    /** Anki took none of the answers; `blocked` says why if the stub is suspended or buried. */
    | { kind: "refused"; blocked: string | null }
    /** Anki already has an answer given at or after `capturedAt`: nothing sent. */
    | { kind: "already" }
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
 * it again.
 *
 * - `capturedAt`: when the answer was given in this browser. If the stub's
 *   counts record an answer captured then or later, this one already went
 *   through (a tab closed, or another tab sent it before the waiting list
 *   caught up): nothing is sent. Recorded with the counts right after Anki
 *   takes it.
 * - `onTaken`: called as soon as Anki has taken an answer.
 * - `review`: Bunpro's state of the item, if known: its counts are exact.
 *   Otherwise the stub's counts go up by the answers sent; if that's more than
 *   Bunpro has (a miss counts only with its wrap-up), syncing adopts Bunpro's.
 *   Never less, so syncing can't take them for answers given elsewhere.
 */
export async function applyToStub(
    stub: StubRef,
    reviewId: number,
    grades: readonly (1 | 3)[],
    options: {
        capturedAt?: number;
        onTaken?: () => void;
        review?: ReviewState;
    } = {},
): Promise<Applied> {
    const { capturedAt } = options;
    if (
        capturedAt !== undefined &&
        (stub.counts?.forwardedAt ?? 0) >= capturedAt
    )
        return { kind: "already" };
    let taken = 0;
    for (const ease of grades) {
        let ok: boolean;
        try {
            ok = await answerStub(stub.cardId, ease);
        } catch (error) {
            if (taken === 0) throw error;
            ok = false;
        }
        if (!ok) break;
        if (taken++ === 0) options.onTaken?.();
    }
    if (taken === 0) return { kind: "refused", blocked: blockedBy(stub.queue) };

    const sent = grades.slice(0, taken);
    try {
        const forwardedAt = capturedAt ?? stub.counts?.forwardedAt;
        const counts = options.review
            ? { ...countsOf(options.review), forwardedAt }
            : stub.counts && {
                  studied: stub.counts.studied + sent.length,
                  misses:
                      stub.counts.misses + sent.filter((g) => g === 1).length,
                  forwardedAt,
              };
        const link = loadLink();
        if (counts && link && (await hasCountsField(link)))
            await writeCounts(stub.noteId, counts);
    } catch (error) {
        console.warn("[bunpro-fsrs] couldn't record Bunpro's counts", error);
    }

    const correct = sent[taken - 1] === 3;
    const label = correct ? "Good" : "Again";
    let followed: string;
    let followFailed = false;
    try {
        followed = await followAnki(stub, reviewId, label, correct);
    } catch (error) {
        followed = `${label} sent to Anki, but couldn't follow it on Bunpro: ${String(error)}`;
        followFailed = true;
    }
    return { kind: "applied", followed, followFailed, taken };
}
