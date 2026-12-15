/**
 * Carrying out the events detect.ts found (events.ts). Each handler does its
 * requests and returns what happened; syncDue.ts turns that into notices.
 */
import { anki } from "@/anki/connect";
import { type Stub, writeCounts } from "@/anki/stubs";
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
 * `t`, then Good at `t + 1` for its wrap-up. Each carries Bunpro's state, so
 * the counts written are Bunpro's exact ones; the last one tells how many
 * answers they stand for.
 */
export function handleFoundAnswers(event: FoundAnswers): void {
    const { reviewId, missed, answered, review } = event;
    const t = Date.now();
    if (missed) saveAnswer({ reviewId, grade: 1, at: t, review });
    saveAnswer({
        reviewId,
        grade: 3,
        at: missed ? t + 1 : t,
        review,
        found: { answered },
    });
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
