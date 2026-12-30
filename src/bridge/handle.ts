/**
 * Carrying out the events detect.ts found (events.ts). Each handler does its
 * requests and returns what happened, or reports a change on Bunpro as soon as
 * it's made; entries.ts words both for the Log.
 */
import { anki } from "@/anki/connect";
import {
    answersSince,
    blockedBy,
    countsOf,
    readStubs,
    type ReviewRow,
    type Stub,
    writeCounts,
} from "@/anki/stubs";
import type { HistoryEntry } from "@/bunpro/history";
import {
    fetchReviewsFor,
    type ItemRef,
    type ReviewState,
} from "@/bunpro/items";
import { addReview, removeReview } from "@/bunpro/streak";
import {
    type FoundPart,
    loadExperiments,
    saveAnswer,
    type StoredAnswer,
} from "@/storage";

import type {
    AddBack,
    AnkiDue,
    AnkiNew,
    BunproReset,
    FoundAnswers,
    Park,
    RecordCounts,
    ReviewReplaced,
} from "./events";
import type { Moved, Notice, Why } from "./entries";
import { unpairedEntries } from "./pairing";
import { afterChange, repark, setStages } from "./repark";

/** Told of each change on Bunpro, as soon as it's made. */
type Report = (change: Moved, why: Why) => Promise<void>;

/** What recovering ignored answers of the review needs, whichever way they were found. */
export const ignoredOf = (name: string, review: ReviewState) => ({
    reviewId: review.id,
    item: review.item,
    name,
    counts: countsOf(review),
});

/** Follows the new review, as Link existing would. */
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
    return { kind: "replaced" };
}

/** Records Bunpro's counts on the stub. */
export const handleCounts = (stub: Stub, event: RecordCounts): Promise<void> =>
    writeCounts(stub.noteId, event.counts);

/** Where a found answer was recovered from: the Experiments switch that sent it. */
type Source = "last24h" | "lastSession" | "older";

/**
 * Found answers without the first one if Anki has it: the oldest closes the
 * attempt still open in `rows` (the card's review-log rows), so an Again there
 * is one Anki already heard.
 */
export function dropHeardAgain<T extends { grade: 1 | 3 }>(
    found: T[],
    rows: readonly ReviewRow[],
): T[] {
    const { open } = answersSince(rows, 0);
    return open > 0 && found[0]?.grade === 1 ? found.slice(1) : found;
}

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
 * recorded, so the next sync doesn't find the same answers again. Returns a
 * notice for each switch that left something out.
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
): Promise<Notice[]> {
    const { reviewId, misses, answered, review } = event;
    const experiments = loadExperiments();
    // The history is newest first; the stub lacks `answered` of the entries
    // Anki has no answer for.
    const taken = unpairedEntries(
        history.filter((entry) => entry.reviewId === reviewId),
        rows,
    ).slice(0, answered);
    const takenMisses = taken.filter((entry) => !entry.correct).length;
    // A sent entry both lists have counts under the last session if that
    // switch is on, else under the last 24 hours: the one that got it sent.
    const sourceOf = ({ sources }: HistoryEntry): Exclude<Source, "older"> =>
        sources.lastSession && experiments.lastSession
            ? "lastSession"
            : "last24h";
    const sent = taken.filter(
        ({ sources }) =>
            (sources.lastSession && experiments.lastSession) ||
            (sources.last24h && experiments.last24h),
    );
    const notSent = taken.filter((entry) => !sent.includes(entry));
    const olderCount = answered - taken.length;
    // The one answer the older ones stand for: missed if more misses were
    // counted than the history has.
    const olderGrades: (1 | 3)[] =
        olderCount === 0 ? [] : misses > takenMisses ? [1, 3] : [3];
    // The totals can count more misses than there are older reviews (past 100).
    const missed = Math.min(olderCount, Math.max(0, misses - takenMisses));
    const lacked: {
        grade: 1 | 3;
        hour?: number;
        source: NonNullable<StoredAnswer["source"]>;
    }[] = [];
    const older = { kind: "older", reviews: olderCount, missed } as const;
    if (experiments.older)
        for (const grade of olderGrades) lacked.push({ grade, source: older });
    for (const entry of [...sent].reverse()) {
        const { correct, hour } = entry;
        const source = { kind: sourceOf(entry) };
        if (!correct) lacked.push({ grade: 1, hour, source });
        lacked.push({ grade: 3, hour, source });
    }
    // A reset on Bunpro clears its misses, but Anki's earlier Agains stay.
    const queued = dropHeardAgain(
        lacked,
        rows.filter((row) => row.id >= (review.startedAt ?? 0)),
    );
    // A history entry not sent counts under the last session if it has it.
    const leftOf = (source: Source) =>
        notSent.filter(
            ({ sources }) =>
                (sources.lastSession ? "lastSession" : "last24h") === source,
        );
    const sentGrades = (source: Source) =>
        queued.filter((q) => q.source.kind === source).map((q) => q.grade);
    // What a source left out, and what recovering it would need.
    const part = (source: Source): FoundPart => {
        if (source === "older")
            return experiments.older
                ? {
                      sent: olderCount,
                      left: 0,
                      grades: sentGrades(source),
                      missed,
                  }
                : { sent: 0, left: olderCount, grades: olderGrades, missed };
        const entries = leftOf(source);
        return {
            sent: sent.filter((entry) => sourceOf(entry) === source).length,
            left: entries.length,
            grades: [...entries]
                .reverse()
                .flatMap(({ correct }) => (correct ? [3] : [1, 3])),
        };
    };
    const left = leftOut(
        {
            lastSession: part("lastSession"),
            last24h: part("last24h"),
            older: part("older"),
        },
        review,
        stub.name,
    );
    if (queued.length === 0) {
        await writeCounts(stub.noteId, countsOf(review));
        return left;
    }
    // Inferred answers are older than every history entry: they take the ms
    // just before the oldest taken hour (or before now), in their order.
    const inferred = queued.filter(({ hour }) => hour === undefined).length;
    const oldest = taken.at(-1)?.hour ?? Date.now();
    // All stored before the sync goes on: it must see them as waiting. A
    // second sync can't find more answers for the item while these wait
    // (syncDue skips items with waiting answers), so the keys stay unique.
    await Promise.all(
        queued.map(({ grade, hour, source }, i) =>
            saveAnswer({
                reviewId,
                grade,
                at: hour === undefined ? oldest - inferred + i : hour + i,
                review,
                source,
            }),
        ),
    );
    return left;
}

/** A notice, with its Recover button, for each source whose switch left reviews out. */
export function leftOut(
    sources: Record<Source, FoundPart>,
    review: ReviewState,
    name: string,
): Notice[] {
    return (["lastSession", "last24h", "older"] as const).flatMap((source) => {
        const part = sources[source];
        if (part.left === 0) return [];
        const recover = {
            ...ignoredOf(name, review),
            kind: "found" as const,
            source,
            part,
        };
        return [
            { kind: "notSent" as const, source, grades: part.grades, recover },
        ];
    });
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
): Promise<Notice[]> {
    const { review } = event;
    const counts = countsOf(review);
    const { goods, missedGoods } = answersSince(rows, event.startedAt);
    const answered = counts.studied - goods;
    let found: Notice[] = [];
    if (answered > 0)
        found = await handleFoundAnswers(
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
    return [{ kind: "reset" }, ...found];
}

/**
 * The stage changes that leave an item at `streak` due at `target`: only a
 * lowering makes it due, so it is raised to one above first if it isn't above
 * already.
 */
const stagesToDue = (
    streak: number,
    target: number,
): [number] | [number, number] =>
    streak > target ? [target] : [target + 1, target];

/**
 * Lowers the item, which makes it due on Bunpro at once: to `stage`, or one
 * stage if none is given. If the lowering after a raise fails, the item stays
 * up there, not due, and the next check lowers it with one write: it is due in
 * Anki still.
 */
export async function handleAnkiDue(
    stub: Stub,
    item: ItemRef,
    { review, stage }: AnkiDue,
    report: Report,
): Promise<void> {
    const target = stage ?? Math.max(0, review.streak - 1);
    const change = await setStages(
        item,
        review,
        stagesToDue(review.streak, target),
    );
    await report(change, { why: "ankiDue", interval: stub.interval });
}

/**
 * Removes the item from reviews on Bunpro; it comes back as a lesson. The
 * stub's counts go to 0/0: the lesson starts a new count, and Bunpro's own
 * are of no use while the item is removed.
 *
 * The card is read again first: another browser, which doesn't share our lock,
 * may have been bridging it (a new card until it's scheduled) or have deleted
 * it. False if so: nothing is removed or written.
 */
export async function handleAnkiNew(
    stub: Stub,
    item: ItemRef,
    { review }: AnkiNew,
    report: Report,
): Promise<boolean> {
    const now = (await readStubs([stub.cardId])).at(0);
    if (now?.cardType !== 0) return false;
    const reply = await removeReview(review.id, item);
    const after = await afterChange(reply, item, review.id);
    await report(
        { item, reviewId: review.id, before: review, after },
        { why: "ankiNew" },
    );
    await writeCounts(stub.noteId, { studied: 0, misses: 0 });
    return true;
}

/** Moves an item just added back: left due at the stage, or parked at it. */
const moveAdded = (
    item: ItemRef,
    review: ReviewState,
    { stage, due }: NonNullable<AddBack["move"]>,
) =>
    due
        ? setStages(item, review, stagesToDue(review.streak, stage))
        : repark(item, review.id, stage);

/**
 * Adds the removed item back to reviews (stage 0, due now) and moves it to the
 * stage of `move`, if any. Bunpro's counts are recorded as the stub's, whatever
 * they are after the removal: if they dropped, the next sync would take it for
 * a reset on Bunpro. The item is reported as added even if what follows fails.
 */
export async function handleAddBack(
    stub: Stub,
    item: ItemRef,
    { review: before, move }: AddBack,
    report: Report,
): Promise<void> {
    await addReview(item);
    let after: ReviewState | null = null;
    let moved = false;
    const added = () =>
        report(
            { item, reviewId: after?.id ?? before.id, before, after },
            { why: "addBack", moved, blocked: blockedBy(stub.queue) },
        );
    const reviews = await fetchReviewsFor([item]).catch(
        async (error: unknown) => {
            await added();
            throw error;
        },
    );
    const review = reviews.at(0);
    if (!review)
        throw new Error(
            "Bunpro doesn't show the item in its reviews after adding it.",
        );
    after = review;
    try {
        await writeCounts(stub.noteId, countsOf(review));
        if (!move) return;
        const change = await moveAdded(item, review, move);
        if (change) {
            after = change.after;
            moved = true;
        }
    } finally {
        await added();
    }
}

/** Re-parks the item at its interval's stage; false if nothing needed writing. */
export async function handlePark(
    stub: Stub,
    item: ItemRef,
    { review, stage, dueAt }: Park,
    report: Report,
): Promise<boolean> {
    const change = await repark(item, review.id, stage, review.nextReview);
    if (!change) return false;
    await report(change, {
        why: "park",
        stage,
        interval: stub.interval,
        blocked: blockedBy(stub.queue),
        dueAt,
    });
    return true;
}
