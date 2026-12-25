/** Loads the script's modules afresh (a new page load), linked to the fake Anki. */
import { vi } from "vitest";

import {
    countedByBunpro,
    missedOnBunpro,
    queueJustRead,
    world,
} from "./fakes/world";

/** The deck the fake Anki has, linked. */
export const LINK = {
    deckId: 1,
    deckName: "Bunpro",
    noteTypeId: 2,
    noteTypeName: "Bunpro stub",
    linkedAt: "2026-12-11T00:00:00.000Z",
    bunproUserId: 1,
    bunproUsername: "user1",
};

export async function load() {
    vi.resetModules();
    const [sync, forward, inflight, storage, autoBridge, queue] =
        await Promise.all([
            import("@/bridge/syncDue"),
            import("@/bridge/forward"),
            import("@/bridge/inflight"),
            import("@/storage"),
            import("@/bridge/autoBridge"),
            import("@/queueDb"),
        ]);
    if (!storage.loadLink()) storage.saveLink(LINK, { quiet: true });
    const full = () => sync.syncDue({ manual: true });
    /**
     * An automatic run within the hour after a full check, the review queue
     * just read: a quick check.
     */
    const quick = () => {
        world().gm.set("syncLastFull", Date.now());
        queueJustRead();
        return sync.syncDue();
    };
    /** Sends waiting answers, as each sync does first, and waits for them. */
    const settled = () => forward.afterAnswers(async () => {});
    /** An answer on Bunpro's page: Bunpro counts it, then the page reports it. */
    const forwardAnswer: typeof forward.forwardAnswer = (answer) => {
        if (answer.correct) countedByBunpro(answer.reviewId);
        else missedOnBunpro(answer.reviewId);
        forward.forwardAnswer(answer);
    };
    /** An answer of the page's already waiting: Bunpro counted it too. */
    const saveAnswer: typeof storage.saveAnswer = (answer) => {
        const { grade, review, lesson, fromLesson } = answer;
        if (!review && !lesson && !fromLesson) {
            if (grade === 3) countedByBunpro(answer.reviewId);
            else missedOnBunpro(answer.reviewId);
        }
        return storage.saveAnswer(answer);
    };
    return {
        ...sync,
        ...forward,
        forwardAnswer,
        /**
         * The page's report, or the answer it left waiting, alone: the test
         * has set up what Bunpro counted.
         */
        reportAnswer: forward.forwardAnswer,
        storeAnswer: storage.saveAnswer,
        ...inflight,
        ...storage,
        saveAnswer,
        ...autoBridge,
        ...queue,
        full,
        quick,
        settled,
    };
}

export const texts = (reports: { text: string }[]) =>
    reports.map((r) => r.text).join(" | ");
