/**
 * Settings → Log's Recover button: sends Anki the answers syncing told as
 * ignored (their Experiments switch was off). Ignoring them recorded Bunpro's
 * counts, so no sync finds them again; they are sent from what the log entry
 * kept, and only while the item is as it was then.
 */
import {
    blockedBy,
    countsOf,
    findStub,
    reviewRows,
    type Stub,
} from "@/anki/stubs";
import { accountMismatch } from "@/bunpro/account";
import { fetchReviewsFor, type ReviewState } from "@/bunpro/items";
import {
    type FoundPart,
    loadAnswers,
    loadLink,
    loadRecover,
    type Recover,
    removeRecover,
    saveAnswer,
} from "@/storage";
import { notify } from "@/ui/notice";
import { messageOf } from "@/util";

import { fsrsProblem } from "./detect";
import { afterAnswers, flushPending } from "./forward";
import { dropHeardAgain } from "./handle";
import { forgetIgnored, queueUnheard } from "./wrapupMisses";

/** Recovers what the log entry `id` says was ignored. Never rejects: it tells why it couldn't. */
export async function recover(id: number): Promise<void> {
    const name = loadRecover(id)?.name;
    if (name === undefined) return;
    try {
        await afterAnswers(() => recoverEntry(id));
    } catch (error) {
        notify(
            "error",
            `${name}: couldn't recover the answers: ${messageOf(error)}`,
        );
    }
}

/** Under the lock, the waiting answers sent (afterAnswers). */
async function recoverEntry(id: number): Promise<void> {
    // Read again: another tab may have recovered it while we waited.
    const data = loadRecover(id);
    if (!data) return;
    const item = await readItem(data);
    if ("text" in item) {
        if (item.gone) removeRecover(id);
        notify("warn", item.text);
        return;
    }
    const { stub, review } = item;
    const queued =
        data.kind === "found"
            ? await queueFound(stub, review, data)
            : (await queueUnheard(stub, review, Date.now())) > 0;
    // Only now that the answers are stored: before, they could be lost.
    removeRecover(id);
    if (!queued) {
        notify("warn", changed(data.name).text);
        return;
    }
    // Anki hears these misses now, so later ones are counted from none again.
    if (data.kind === "wrapup") forgetIgnored(data.reviewId);
    await flushPending();
}

/** Why nothing is sent. */
interface Refusal {
    text: string;
    /** The answers can never be sent now: the button goes too. */
    gone: boolean;
}

const notRecovered = (name: string, why: string, gone: boolean): Refusal => ({
    text: `${name}: not recovered${why}`,
    gone,
});

const changed = (name: string) =>
    notRecovered(name, ", this item has changed since.", true);

/** The item's stub and review as they are now, or why nothing can be sent to it. */
async function readItem({
    name,
    item,
    reviewId,
}: Recover): Promise<Refusal | { stub: Stub; review: ReviewState }> {
    const link = loadLink();
    if (!link) return notRecovered(name, ", not linked to Anki.", false);
    const mismatch = await accountMismatch(link);
    if (mismatch) return notRecovered(name, `. ${mismatch}`, false);
    const stub = await findStub(link, item);
    if (!stub) return notRecovered(name, ", it isn't bridged any more.", true);
    if (stub.newer)
        return notRecovered(
            name,
            ", its bridge state was written by a newer version of this script. Update the script.",
            false,
        );
    const [review] = await fetchReviewsFor([item]);
    if (review?.id !== reviewId || stub.reviewId !== reviewId)
        return changed(name);
    const fsrs = fsrsProblem(stub, review);
    if (fsrs) return { text: `Not recovered: ${fsrs.text}`, gone: false };
    // Before the blocked check: a suspended new card is new too.
    if (stub.cardType === 0)
        return notRecovered(name, ", it's new in Anki.", true);
    // Queued, the answers would be dropped as refused.
    const blocked = blockedBy(stub.queue);
    if (blocked)
        return notRecovered(
            name,
            `, its stub is ${blocked} in Anki. Unsuspend or unbury it, then try again.`,
            false,
        );
    if ((await loadAnswers()).some((a) => a.reviewId === reviewId))
        return notRecovered(
            name,
            " yet, an earlier answer is still waiting for Anki. Try again once it's sent.",
            false,
        );
    return { stub, review };
}

/**
 * Queues one source's ignored answers as found answers (handle.ts), dated just
 * before now. False if the item has changed or Anki lacks none of them.
 *
 * Mid-wrap-up counts as changed: the attempt open in Anki is that wrap-up's, so
 * a recovered Good would close it, and passing it changes the counts anyway.
 */
async function queueFound(
    stub: Stub,
    review: ReviewState,
    { counts, source, part }: Extract<Recover, { kind: "found" }>,
): Promise<boolean> {
    const same = (now: Stub["counts"]) =>
        now?.studied === counts.studied && now.misses === counts.misses;
    if (
        !same(stub.counts) ||
        !same(countsOf(review)) ||
        review.pendingMisses > 0
    )
        return false;
    // As syncing does: rows from before a reset say nothing about this attempt.
    const rows = (await reviewRows(stub.cardId)).filter(
        (row) => row.id >= (review.startedAt ?? 0),
    );
    const grades = dropHeardAgain(
        part.grades.map((grade) => ({ grade })),
        rows,
    ).map(({ grade }) => grade);
    const none: FoundPart = { sent: 0, left: 0, grades: [] };
    const found = {
        answered: part.left,
        fromHistory: source === "older" ? 0 : part.left,
        sources: {
            lastSession: none,
            last24h: none,
            older: none,
            [source]: { ...part, sent: part.left, left: 0, grades },
        },
    };
    const first = Date.now() - grades.length;
    await Promise.all(
        grades.map((grade, i) =>
            saveAnswer({
                reviewId: review.id,
                grade,
                at: first + i,
                review,
                ...(i === grades.length - 1 ? { found } : {}),
            }),
        ),
    );
    return grades.length > 0;
}
