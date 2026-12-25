/**
 * Settings → Log's Recover button: sends Anki the answers syncing told as
 * ignored (their Experiments switch was off). Ignoring them recorded Bunpro's
 * counts, so no sync finds them again; they are sent from what the log entry
 * kept, and only while the item is as it was then.
 */
import {
    ankiDayOrNull,
    blockedBy,
    cardStatsOf,
    countsOf,
    findStub,
    reviewRows,
    type Stub,
} from "@/anki/stubs";
import { accountMismatch } from "@/bunpro/account";
import { fetchReviewsFor, type ReviewState } from "@/bunpro/items";
import {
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
import { itemStats, notRecoveredEntry } from "./entries";
import { afterAnswers, flushPending } from "./forward";
import { dropHeardAgain } from "./handle";
import { forgetIgnored, queueUnheard } from "./wrapupMisses";

/** What was read of the item, for the Log. */
interface Read {
    stub?: Stub;
    review?: ReviewState;
}

/** Logs why the answers `data` stands for weren't sent. */
async function tellNotRecovered(
    kind: "warn" | "error",
    { name, item, reviewId }: Recover,
    why: string,
    { stub, review }: Read,
): Promise<void> {
    const card = stub ? cardStatsOf(stub, await ankiDayOrNull()) : null;
    notify(kind, notRecoveredEntry(name, why), {
        stats: itemStats(
            item,
            reviewId,
            { before: review ?? null },
            { before: card },
        ),
    });
}

/** Recovers what the log entry `id` says was ignored. Never rejects: it tells why it couldn't. */
export async function recover(id: number): Promise<void> {
    const data = await loadRecover(id);
    if (!data) return;
    const read: Read = {};
    try {
        await afterAnswers(() => recoverEntry(id, read));
    } catch (error) {
        await tellNotRecovered("error", data, messageOf(error), read);
    }
}

/** Under the lock, the waiting answers sent (afterAnswers). */
async function recoverEntry(id: number, read: Read): Promise<void> {
    // Read again: another tab may have recovered it while we waited.
    const data = await loadRecover(id);
    if (!data) return;
    const item = await readItem(data, read);
    if ("why" in item) {
        if (item.gone) await removeRecover(id);
        await tellNotRecovered("warn", data, item.why, read);
        return;
    }
    const { stub, review } = item;
    const queued =
        data.kind === "found"
            ? await queueFound(stub, review, data)
            : (await queueUnheard(stub, review, Date.now(), true)) > 0;
    // Only now that the answers are stored: before, they could be lost.
    await removeRecover(id);
    if (!queued) {
        await tellNotRecovered("warn", data, CHANGED.why, read);
        return;
    }
    // Anki hears these misses now, so later ones are counted from none again.
    if (data.kind === "wrapup") forgetIgnored(data.reviewId);
    await flushPending();
}

/** Why nothing is sent. */
interface Refusal {
    why: string;
    /** The answers can never be sent now: the button goes too. */
    gone: boolean;
}

const refused = (why: string, gone: boolean): Refusal => ({ why, gone });

const CHANGED = refused("this item has changed since", true);

/** The item's stub and review as they are now, or why nothing can be sent to it. */
async function readItem(
    { item, reviewId }: Recover,
    read: Read,
): Promise<Refusal | { stub: Stub; review: ReviewState }> {
    const link = loadLink();
    if (!link) return refused("not linked to Anki", false);
    const mismatch = await accountMismatch(link);
    if (mismatch) return refused(mismatch, false);
    const stub = await findStub(link, item);
    if (!stub) return refused("it isn't bridged any more", true);
    read.stub = stub;
    if (stub.newer)
        return refused(
            "its stub was written by a newer version of this script; update the script",
            false,
        );
    const [review] = await fetchReviewsFor([item]);
    if (review) read.review = review;
    if (review?.id !== reviewId || stub.reviewId !== reviewId) return CHANGED;
    const fsrs = fsrsProblem(stub, review);
    if (fsrs) return refused(fsrs.reason, false);
    // Before the blocked check: a suspended new card is new too.
    if (stub.cardType === 0) return refused("it's new in Anki", true);
    // Queued, the answers would be dropped as refused.
    const blocked = blockedBy(stub.queue);
    if (blocked)
        return refused(
            `its card is ${blocked} in Anki; unsuspend or unbury it, then try again`,
            false,
        );
    if ((await loadAnswers()).some((a) => a.reviewId === reviewId))
        return refused(
            "an earlier answer is still waiting for Anki; try again once it's sent",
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
    const answerSource =
        source === "older"
            ? { kind: source, reviews: part.left, missed: part.missed }
            : { kind: source };
    const first = Date.now() - grades.length;
    await Promise.all(
        grades.map((grade, i) =>
            saveAnswer({
                reviewId: review.id,
                grade,
                at: first + i,
                review,
                source: answerSource,
                recovered: true,
            }),
        ),
    );
    return grades.length > 0;
}
