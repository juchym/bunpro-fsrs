/**
 * Carrying out the events detect.ts found (events.ts). Each handler does its
 * requests and returns what happened; syncDue.ts turns that into notices.
 */
import { anki } from "@/anki/connect";
import { countsOf, type Stub, writeCounts } from "@/anki/stubs";
import type { ItemRef } from "@/bunpro/items";
import { setStreak } from "@/bunpro/streak";

import type {
    AnkiDue,
    BunproDue,
    Problem,
    RecordCounts,
    ReviewElsewhere,
    ReviewReplaced,
} from "./events";
import { applyToStub } from "./forward";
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
 * Answers Bunpro has that the stub never got. Bunpro counts a miss
 * and its wrap-up re-ask as one answer (seen 2026-12-12: Again, Good took a
 * stub from 1/0 to 2/1), so a missed one is Again, Good, as in the browser,
 * and a correct one Good. Several collapse into one (missed if any was): their
 * order is unknown, and same-moment repeats would teach FSRS nothing anyway.
 */
export async function handleReview(
    stub: Stub,
    { review, answered, missed }: ReviewElsewhere,
): Promise<Notice | Problem> {
    const grades: (1 | 3)[] = missed > 0 ? [1, 3] : [3];
    const result = await applyToStub(stub, review.id, grades, { review });
    if (result.kind === "refused") {
        // A suspended or buried stub drops them, as in the browser; otherwise
        // the counts stay behind and the next check tries again.
        if (result.blocked)
            await writeCounts(stub.noteId, {
                ...countsOf(review),
                forwardedAt: stub.counts?.forwardedAt,
            });
        return {
            kind: "problem",
            key: `${review.id}:elsewhere`,
            text: `${stub.name} (answered on another device, but Anki refused it${result.blocked ? `: the stub is ${result.blocked}` : "; will retry"})`,
        };
    }
    const given =
        result.taken === 2
            ? "a miss: Again, then Good for its wrap-up"
            : grades[0] === 3
              ? "Good"
              : "Again";
    const collapsed = answered > 1;
    const partial = result.taken < grades.length;
    return {
        kind: "notice",
        level: collapsed || partial || result.followFailed ? "warn" : "ok",
        text: `${stub.name}: ${answered === 1 ? "an answer" : `${answered} answers`} from another device sent to Anki${collapsed ? ` as one (${given}): their order is unknown` : ` (${given})`}${partial ? ", the rest refused" : ""}. ${result.followed}`,
    };
}

/** Lowers the item one stage, which makes it due on Bunpro at once. */
export const handleAnkiDue = (event: AnkiDue): Promise<void> =>
    setStreak(event.review.id, event.review.streak - 1);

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
