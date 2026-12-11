/**
 * Forwards Bunpro answers to the stubs in Anki: a miss is Again (the stub goes
 * into its one relearning step, like Bunpro's wrap-up), a correct answer is
 * Good (a wrap-up answer graduates the stub back to review).
 *
 * Answers go one at a time, in order. If Anki can't take one (not running, or
 * the card is suspended, buried or open in Anki's reviewer), it waits in
 * Tampermonkey's storage and is retried with the next answer or page load.
 */
import { AnkiError } from "@/anki/connect";
import { answerStub, findStubByReviewId } from "@/anki/stubs";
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

export function forwardAnswer(answer: BunproAnswer): void {
    const pending: PendingAnswer = {
        reviewId: answer.reviewId,
        correct: answer.correct,
        at: answer.at,
    };
    chain = chain
        .then(() => run(pending))
        .catch((error: unknown) => console.error(error));
}

export function retryPending(): void {
    chain = chain
        .then(async () => {
            await flushPending();
        })
        .catch((error: unknown) => console.error(error));
}

async function run(answer: PendingAnswer): Promise<void> {
    // Earlier answers first, so Anki sees them in order.
    if (!(await flushPending())) {
        if (loadLink()) queue(answer);
        return;
    }
    const result = await forward(answer);
    if (result === "retry") queue(answer);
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
        if ((await forward(pending[0])) === "retry") return false;
        pending = pending.slice(1);
        savePending(pending);
    }
    return true;
}

function queue(answer: PendingAnswer) {
    savePending([...loadPending(), answer]);
}

async function forward(
    answer: PendingAnswer,
): Promise<"done" | "skip" | "retry"> {
    const link = loadLink();
    if (!link) return "skip";
    const label = answer.correct ? "Good" : "Again";
    try {
        const stub = await findStubByReviewId(link, answer.reviewId);
        if (!stub) {
            // Not bridged; a new lesson may get its stub now.
            await bridgeLesson(answer.reviewId, answer.correct);
            return "skip";
        }
        if (!(await answerStub(stub.cardId, answer.correct ? 3 : 1))) {
            notify(
                "warn",
                `${stub.name}: Anki refused ${label} (card open in Anki's reviewer, suspended or buried?). Will retry.`,
            );
            return "retry";
        }
        notify(
            "ok",
            `${stub.name}: ${await followAnki(stub, answer.reviewId, label, answer.correct)}`,
        );
        return "done";
    } catch (error) {
        notify(
            "warn",
            error instanceof AnkiError
                ? `Answer not sent to Anki yet: ${error.message} It will be retried.`
                : `Answer not sent to Anki yet: ${String(error)}`,
        );
        return "retry";
    }
}
