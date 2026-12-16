/**
 * Carrying out the events detect.ts found (events.ts). Each handler does its
 * requests and returns what happened; syncDue.ts turns that into notices.
 */
import { anki } from "@/anki/connect";
import {
    answersSince,
    countsOf,
    type ReviewRow,
    type Stub,
    writeCounts,
} from "@/anki/stubs";
import type { HistoryEntry } from "@/bunpro/history";
import type { ItemRef } from "@/bunpro/items";
import { resetReview, setStreak } from "@/bunpro/streak";
import { loadExperiments, saveAnswer } from "@/storage";

import type {
    AnkiDue,
    AnkiNew,
    BunproDue,
    BunproReset,
    FoundAnswers,
    RecordCounts,
    ReviewReplaced,
} from "./events";
import { unpairedEntries } from "./pairing";
import { formatDay, repark } from "./repark";
import { plural } from "@/util";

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
 * The newest of them are in Bunpro's history, each as given: the entries
 * Anki's log has no answer for (pairing.ts) are the ones the stub lacks, which
 * may not be the newest if the item was also answered here. Older ones
 * aren't, and are told by the totals alone, as one answer (missed if more
 * misses were counted than the history has), placed first as the oldest: a
 * few ms before the oldest history answer (or before now, if none was taken).
 * Within one hour the history lists misses before correct answers, so a miss
 * and a correct answer of the same hour may be queued in the wrong order.
 *
 * The Experiments switches (storage.ts) decide which of these are sent; the
 * history still tells which answers it explains, so what isn't sent isn't
 * taken for older answers either. A history entry is sent if a route it was
 * listed by is on (last session, last 24 hours); the one answer for the older
 * ones only if that switch is on. With nothing sent, only the counts are
 * recorded, so the next sync doesn't find the same answers again; `skipped`
 * tells the notice how many weren't sent.
 *
 * `rows` are the card's review-log rows. Their Agains at the end are the ones
 * Anki already has for the attempt open when the stub last got an answer (a
 * miss heard here, or sent from the review page's list). The oldest found
 * answer closes that attempt, so if it is an Again it is dropped: Anki has it.
 */
export async function handleFoundAnswers(
    stub: Stub,
    event: FoundAnswers,
    history: readonly HistoryEntry[],
    rows: readonly ReviewRow[],
): Promise<void> {
    const { reviewId, misses, answered, review } = event;
    const experiments = loadExperiments();
    // The history is newest first; the stub lacks `answered` of the entries
    // Anki has no answer for.
    const taken = unpairedEntries(
        history.filter((entry) => entry.reviewId === reviewId),
        rows,
    ).slice(0, answered);
    const takenMisses = taken.filter((entry) => !entry.correct).length;
    const sent = taken.filter(
        ({ sources }) =>
            (sources.lastSession && experiments.lastSession) ||
            (sources.last24h && experiments.last24h),
    );
    const older = taken.length < answered;
    const queued: { grade: 1 | 3; hour?: number }[] = [];
    if (older && experiments.older) {
        if (misses > takenMisses) queued.push({ grade: 1 });
        queued.push({ grade: 3 });
    }
    for (const { correct, hour } of [...sent].reverse()) {
        if (!correct) queued.push({ grade: 1, hour });
        queued.push({ grade: 3, hour });
    }
    const { open } = answersSince(rows, 0);
    if (open > 0 && queued[0]?.grade === 1) queued.shift();
    const skipped =
        taken.length -
        sent.length +
        (older && !experiments.older ? answered - taken.length : 0);
    if (queued.length === 0) {
        console.info(
            `[bunpro-fsrs] ${stub.name}: ${plural(skipped, "answer")} from elsewhere not sent (turned off in Experiments)`,
        );
        await writeCounts(stub.noteId, countsOf(review));
        return;
    }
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
                    ? {
                          found: {
                              answered,
                              fromHistory: sent.length,
                              ...(skipped > 0 ? { skipped } : {}),
                          },
                      }
                    : {}),
            }),
        ),
    );
}

/**
 * Answers given on Bunpro since it reset the item, which Anki hasn't heard.
 * Bunpro's counts are of the answers since the reset. Anki's review log (`rows`) tells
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
    rows: readonly ReviewRow[],
): Promise<Notice> {
    const { review } = event;
    const counts = countsOf(review);
    const { goods, missedGoods } = answersSince(rows, event.startedAt);
    const answered = counts.studied - goods;
    if (answered > 0)
        await handleFoundAnswers(
            stub,
            {
                kind: "found",
                reviewId: review.id,
                misses: Math.max(0, counts.misses - missedGoods),
                answered,
                review,
            },
            history,
            rows.filter((row) => row.id >= event.startedAt),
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

/** Re-parks the item near Anki's interval (not before its due date); the entry for the moved list. */
export async function handleBunproDue(
    stub: Stub,
    item: ItemRef,
    event: BunproDue,
): Promise<string> {
    const stage = await repark(
        item,
        event.review.id,
        event.wanted,
        event.interval,
    );
    return `${stub.name} → stage ${stage}, due in Anki ${formatDay(event.wanted)}`;
}
