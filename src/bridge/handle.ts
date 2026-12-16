/**
 * Carrying out the events detect.ts found (events.ts). Each handler does its
 * requests and returns what happened; syncDue.ts turns that into notices.
 */
import { anki } from "@/anki/connect";
import {
    ankiAnswersSince,
    countsOf,
    type Stub,
    writeCounts,
} from "@/anki/stubs";
import type { HistoryEntry } from "@/bunpro/history";
import type { ItemRef } from "@/bunpro/items";
import { resetReview, setStreak } from "@/bunpro/streak";
import { saveAnswer } from "@/storage";

import type {
    AnkiDue,
    AnkiNew,
    BunproDue,
    BunproReset,
    FoundAnswers,
    RecordCounts,
    ReviewReplaced,
} from "./events";
import { formatDay, repark } from "./repark";

/** Something to tell the user now. */
export interface Notice {
    kind: "notice";
    level: "ok" | "warn";
    text: string;
}

/** Follows the new review, as Link existing would; the notice to show. */
export async function handleReplaced(
    stub: Stub,
    event: ReviewReplaced,
): Promise<Notice> {
    await anki("updateNoteFields", {
        note: {
            id: stub.noteId,
            fields: { ReviewId: String(event.reviewId) },
        },
    });
    stub.reviewId = event.reviewId;
    stub.counts = null;
    return {
        kind: "notice",
        level: "ok",
        text: `${stub.name}: Bunpro gave it a new review, so its stub now follows that one.`,
    };
}

/** Records Bunpro's counts on the stub. */
export const handleCounts = (stub: Stub, event: RecordCounts): Promise<void> =>
    writeCounts(stub.noteId, event.counts);

/**
 * Answers Bunpro has that the stub never got (see detect.ts): queued like any
 * answer, to be sent in order (forward.ts flushPending). `at` is Bunpro's hour
 * for an answer from its history, plus its place in the queue in ms (a miss's
 * Again and Good, and several answers of one hour, stay apart and in order).
 * Each carries Bunpro's state, so the counts written are Bunpro's exact ones;
 * the last one tells how many answers they stand for.
 *
 * The newest of them are in Bunpro's history, each as given. Older ones
 * aren't, and are told by the totals alone, as one answer (missed if more
 * misses were counted than the history has), placed first as the oldest: a
 * few ms before the oldest history answer (or before now, if none was taken).
 * Within one hour the history lists misses before correct answers, so a miss
 * and a correct answer of the same hour may be queued in the wrong order.
 *
 * `openMisses`: the Agains Anki already has for the attempt open when the stub
 * last got an answer (a miss heard here, or sent from the review page's
 * list). The oldest found answer closes that attempt, so if it is an Again it
 * is dropped: Anki has it.
 */
export async function handleFoundAnswers(
    event: FoundAnswers,
    history: readonly HistoryEntry[],
    openMisses: number,
): Promise<void> {
    const { reviewId, misses, answered, review } = event;
    // The history is newest first, and the stub lacks the newest `answered`.
    // Known gap (accepted 2026-12-15): this assumes every answer newer than
    // the gap's start is one the stub lacks. If the item was also answered
    // in this browser since the last sync, that answer is already in Anki
    // and raised the counts, so the gap stays the same, but the newest
    // history entry is the browser's: its grade is sent again, and the other
    // device's never. Hours are rounded, so nothing tells them apart. It
    // needs one item answered in two places between syncs.
    const taken = history
        .filter((entry) => entry.reviewId === reviewId)
        .slice(0, answered);
    const takenMisses = taken.filter((entry) => !entry.correct).length;
    const queued: { grade: 1 | 3; hour?: number }[] = [];
    if (taken.length < answered && misses > takenMisses)
        queued.push({ grade: 1 });
    if (taken.length < answered) queued.push({ grade: 3 });
    for (const { correct, hour } of [...taken].reverse()) {
        if (!correct) queued.push({ grade: 1, hour });
        queued.push({ grade: 3, hour });
    }
    if (openMisses > 0 && queued[0]?.grade === 1) queued.shift();
    // Inferred answers are older than every history entry: they take the ms
    // just before the oldest taken hour (or before now), in their order.
    const inferred = queued.filter(({ hour }) => hour === undefined).length;
    const oldest = taken.at(-1)?.hour ?? Date.now();
    // All stored before the sync goes on: it must see them as waiting. A
    // second sync can't find more answers for the item while these wait
    // (syncDue skips items with waiting answers), so the keys stay unique.
    await Promise.all(
        queued.map(({ grade, hour }, i) =>
            saveAnswer({
                reviewId,
                grade,
                at: hour === undefined ? oldest - inferred + i : hour + i,
                review,
                ...(i === queued.length - 1
                    ? { found: { answered, fromHistory: taken.length } }
                    : {}),
            }),
        ),
    );
}

/**
 * Answers given on Bunpro since it reset the item, which Anki hasn't heard.
 * Bunpro's counts are of the answers since the reset. Anki's review log tells
 * which of them it has (heard live in a browser): each closed answer ends in
 * a Good, a miss in an Again before it. The rest are queued as found answers;
 * with none left, the counts are only recorded. Only the rows since the reset
 * say which Agains are open: an attempt open before it is gone on Bunpro.
 * The notice is shown once: afterwards the counts are Bunpro's, so no drop
 * is seen again.
 */
export async function handleReset(
    stub: Stub,
    event: BunproReset,
    history: readonly HistoryEntry[],
): Promise<Notice> {
    const { review } = event;
    const counts = countsOf(review);
    const { goods, missedGoods, open } = await ankiAnswersSince(
        stub.cardId,
        event.startedAt,
    );
    const answered = counts.studied - goods;
    if (answered > 0)
        await handleFoundAnswers(
            {
                kind: "found",
                reviewId: review.id,
                misses: Math.max(0, counts.misses - missedGoods),
                answered,
                review,
            },
            history,
            open,
        );
    else await writeCounts(stub.noteId, counts);
    return {
        kind: "notice",
        level: "warn",
        text: `${stub.name}: reset on Bunpro. Anki keeps its schedule and Bunpro follows it; to start over, reset its stub in Anki.`,
    };
}

/** Lowers the item one stage, which makes it due on Bunpro at once. */
export const handleAnkiDue = (event: AnkiDue): Promise<void> =>
    setStreak(event.review.id, event.review.streak - 1);

/** Resets the item on Bunpro (stage 0, due now) and the stub's counts to match. */
export async function handleAnkiNew(
    stub: Stub,
    item: ItemRef,
    event: AnkiNew,
): Promise<void> {
    await resetReview(event.review.id, item);
    await writeCounts(stub.noteId, { studied: 0, misses: 0 });
}

/** Re-parks the item to Anki's due date; the entry for the moved list. */
export async function handleBunproDue(
    stub: Stub,
    item: ItemRef,
    event: BunproDue,
): Promise<string> {
    const parked = await repark(item, event.review.id, event.wanted);
    return parked.nextReview
        ? `${stub.name} → ${formatDay(parked.nextReview)}`
        : stub.name;
}
