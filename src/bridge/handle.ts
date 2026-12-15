/**
 * Carrying out the events detect.ts found (events.ts). Each handler does its
 * requests and returns what happened; syncDue.ts turns that into notices.
 */
import { anki } from "@/anki/connect";
import { type Stub, writeCounts } from "@/anki/stubs";
import type { HistoryEntry } from "@/bunpro/history";
import type { ItemRef } from "@/bunpro/items";
import { resetReview, setStreak } from "@/bunpro/streak";
import { saveAnswer } from "@/storage";

import type {
    AnkiDue,
    AnkiNew,
    BunproDue,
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

/** Keeps the stub's `forwardedAt`. */
export const handleCounts = (stub: Stub, event: RecordCounts): Promise<void> =>
    writeCounts(stub.noteId, {
        ...event.counts,
        forwardedAt: stub.counts?.forwardedAt,
    });

/**
 * Answers Bunpro has that the stub never got (see detect.ts): queued like any
 * answer, to be sent in order (forward.ts flushPending). A miss is Again at
 * `t`, then Good at `t + 1` for its wrap-up, and so on from `t` (never
 * Bunpro's hour: `at` sorts the queue and says what was sent already). Each
 * carries Bunpro's state, so the counts written are Bunpro's exact ones; the
 * last one tells how many answers they stand for.
 *
 * The newest of them are in Bunpro's history, each as given. Older ones
 * aren't, and are told by the totals alone, as one answer (missed if more
 * misses were counted than the history has), placed first as the oldest.
 * Within one hour the history lists misses before correct answers, so a miss
 * and a correct answer of the same hour may be queued in the wrong order.
 */
export async function handleFoundAnswers(
    event: FoundAnswers,
    history: readonly HistoryEntry[],
): Promise<void> {
    const { reviewId, misses, answered, review } = event;
    // The history is newest first, and the stub lacks the newest `answered`.
    // Known gap (accepted 2026-12-15): this assumes every answer newer than
    // the gap's start is one the stub lacks. If the item was also answered
    // in this browser since the last sync, that answer is already in Anki
    // and raised the counts, so the gap stays the same, but the newest
    // history entry is the browser's: its grade is sent again, and the other
    // device's never. Hours are rounded, so `forwardedAt` can't tell them
    // apart. It needs one item answered in two places between syncs.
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
    const t = Date.now();
    // All stored before the sync goes on: it must see them as waiting.
    await Promise.all(
        queued.map(({ grade, hour }, i) =>
            saveAnswer({
                reviewId,
                grade,
                at: t + i,
                review,
                ...(hour === undefined ? {} : { answeredHour: hour }),
                ...(i === queued.length - 1
                    ? { found: { answered, fromHistory: taken.length } }
                    : {}),
            }),
        ),
    );
}

/** Lowers the item one stage, which makes it due on Bunpro at once. */
export const handleAnkiDue = (event: AnkiDue): Promise<void> =>
    setStreak(event.review.id, event.review.streak - 1);

/** Resets the item on Bunpro (stage 0, due now) and the stub's counts to match; keeps `forwardedAt`. */
export async function handleAnkiNew(
    stub: Stub,
    item: ItemRef,
    event: AnkiNew,
): Promise<void> {
    await resetReview(event.review.id, item);
    await writeCounts(stub.noteId, {
        studied: 0,
        misses: 0,
        forwardedAt: stub.counts?.forwardedAt,
    });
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
