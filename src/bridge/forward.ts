/**
 * Forwards Bunpro answers to the stubs in Anki: a miss is Again (the stub goes
 * into its one relearning step, like Bunpro's wrap-up), a correct answer is
 * Good (a wrap-up answer graduates the stub back to review).
 *
 * Answers go one at a time, in order, across all Bunpro tabs (a Web Lock:
 * the waiting answers are shared, so two tabs must not send the same one). If
 * Anki can't take one (not running, or the card is open in Anki's reviewer),
 * it waits in Tampermonkey's storage and is retried with the next answer or
 * page load. A suspended or buried stub's answer is dropped with a warning, so
 * it can't hold up the others.
 */
import { AnkiError } from "@/anki/connect";
import { answerStub, blockedBy, findStubByReviewId } from "@/anki/stubs";
import { pausedForAccount } from "@/bunpro/account";
import type { BunproAnswer } from "@/bunpro/answers";

import { bridgeLesson } from "./autoBridge";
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

export function forwardAnswer(answer: BunproAnswer): void {
    const pending: PendingAnswer = {
        reviewId: answer.reviewId,
        correct: answer.correct,
        at: answer.at,
    };
    enqueue(() => run(pending));
}

export function retryPending(): void {
    enqueue(flushPending);
}

async function run(answer: PendingAnswer): Promise<void> {
    // Earlier answers first, so Anki sees them in order.
    if (!(await flushPending())) {
        if (loadLink()) queue(answer);
        return;
    }
    if (!(await forward(answer))) queue(answer);
}

/** Forwards waiting answers; false if some still can't go through. */
async function flushPending(): Promise<boolean> {
    const now = Date.now();
    let pending = loadPending();
    const stale = pending.filter((p) => now - p.at > PENDING_MAX_AGE_MS);
    if (stale.length > 0) {
        notify(
            "warn",
            `Dropped ${stale.length} answer${stale.length === 1 ? "" : "s"} that couldn't reach Anki within a day.`,
        );
        pending = pending.filter((p) => !stale.includes(p));
        savePending(pending);
    }
    while (pending.length > 0) {
        if (!(await forward(pending[0]))) return false;
        pending = pending.slice(1);
        savePending(pending);
    }
    return true;
}

function queue(answer: PendingAnswer) {
    savePending([...loadPending(), answer]);
}

/** Sends one answer to its stub; false if it should wait and be retried. */
async function forward(answer: PendingAnswer): Promise<boolean> {
    const link = loadLink();
    if (!link) return true;
    // Another account's answers don't belong to these stubs.
    if (await pausedForAccount(link, (text) => notify("warn", text)))
        return true;
    const label = answer.correct ? "Good" : "Again";
    let stub: Awaited<ReturnType<typeof findStubByReviewId>>;
    try {
        stub = await findStubByReviewId(link, answer.reviewId);
        if (!stub) {
            // Not bridged; a new lesson may get its stub now.
            await bridgeLesson(answer.reviewId, answer.correct);
            return true;
        }
        if (!(await answerStub(stub.cardId, answer.correct ? 3 : 1))) {
            const blocked = blockedBy(stub.queue);
            if (blocked) {
                notify(
                    "warn",
                    `${stub.name}: the stub is ${blocked} in Anki, so ${label} wasn't sent. Unsuspend or unbury it to keep it in step.`,
                );
                return true;
            }
            notify(
                "warn",
                `${stub.name}: Anki refused ${label} (card open in Anki's reviewer?). Will retry.`,
            );
            return false;
        }
    } catch (error) {
        notify(
            "warn",
            error instanceof AnkiError
                ? `Answer not sent to Anki yet: ${error.message} It will be retried.`
                : `Answer not sent to Anki yet: ${String(error)}`,
        );
        return false;
    }
    // Anki has the answer now: whatever fails from here, never send it again.
    try {
        notify(
            "ok",
            `${stub.name}: ${await followAnki(stub, answer.reviewId, label, answer.correct)}`,
        );
    } catch (error) {
        notify(
            "warn",
            `${stub.name}: ${label} sent to Anki, but couldn't follow it on Bunpro: ${String(error)}`,
        );
    }
    return true;
}
