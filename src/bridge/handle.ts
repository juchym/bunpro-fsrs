/**
 * Carrying out the events detect.ts found (events.ts). Each handler does its
 * requests and returns what happened; syncDue.ts turns that into notices.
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
import { fetchReviewsFor, type ItemRef } from "@/bunpro/items";
import { addReview, removeReview, setStreak } from "@/bunpro/streak";
import {
    type FoundPart,
    loadExperiments,
    type Recover,
    saveAnswer,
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
import { foundNotices } from "./foundNotices";
import { unpairedEntries } from "./pairing";
import { formatDay, repark } from "./repark";
import { messageOf } from "@/util";

/** Something to tell the user now. */
export interface Notice {
    kind: "notice";
    level: "ok" | "warn";
    text: string;
    /** For ignored answers: what its Recover button needs. */
    recover?: Recover;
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
 * recorded, so the next sync doesn't find the same answers again; `sources`
 * tells by which switch how many weren't sent. Returns the notices for what
 * was left out when nothing was sent (otherwise the sent answers tell it).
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
    const sourceOf = ({ sources }: HistoryEntry): Source =>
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
    const lacked: { grade: 1 | 3; hour?: number; source: Source }[] = [];
    if (experiments.older)
        for (const grade of olderGrades)
            lacked.push({ grade, source: "older" });
    for (const entry of [...sent].reverse()) {
        const { correct, hour } = entry;
        const source = sourceOf(entry);
        if (!correct) lacked.push({ grade: 1, hour, source });
        lacked.push({ grade: 3, hour, source });
    }
    const queued = dropHeardAgain(lacked, rows);
    // A history entry not sent counts under the last session if it has it.
    const leftOf = (source: Source) =>
        notSent.filter(
            ({ sources }) =>
                (sources.lastSession ? "lastSession" : "last24h") === source,
        );
    const skipped = notSent.length + (experiments.older ? 0 : olderCount);
    const sentGrades = (source: Source) =>
        queued.filter((q) => q.source === source).map((q) => q.grade);
    // What a source sent, or, if its switch is off, what it would have sent.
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
        const given = sent.filter((entry) => sourceOf(entry) === source);
        return {
            sent: given.length,
            left: entries.length,
            grades:
                entries.length > 0
                    ? [...entries]
                          .reverse()
                          .flatMap(({ correct }) => (correct ? [3] : [1, 3]))
                    : sentGrades(source),
            // Not derived from the grades: Anki may already have an Again.
            reviews: [...(given.length > 0 ? given : entries)]
                .reverse()
                .map(({ correct }) => correct),
        };
    };
    const sources = () => ({
        lastSession: part("lastSession"),
        last24h: part("last24h"),
        older: part("older"),
    });
    if (queued.length === 0) {
        await writeCounts(stub.noteId, countsOf(review));
        // Nothing was sent, so no answer tells what was found: say it here.
        return foundNotices(sources(), review, stub.name).map((notice) => ({
            ...notice,
            kind: "notice",
            level: "ok",
            text: `${stub.name}: ${notice.text}`,
        }));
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
                              sources: sources(),
                          },
                      }
                    : {}),
            }),
        ),
    );
    return [];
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
    return [
        {
            kind: "notice",
            level: "warn",
            text: `${stub.name}: reset on Bunpro. Anki keeps its schedule and Bunpro follows it; to start over, reset its stub in Anki.`,
        },
        ...found,
    ];
}

/**
 * Lowers the item one stage, which makes it due on Bunpro at once. At stage 0
 * it is raised to 1 first. If the lowering then fails, the item stays at
 * stage 1, not due, and the next check lowers it 1 → 0 the normal way: it is
 * due in Anki still. Logs what Bunpro reported before and right after, to
 * find out why a lowered item sometimes still showed as not due on the next
 * sync (at stage 0 that reads "stage 0 → 0": the stage is read back).
 */
export async function handleAnkiDue(
    stub: Stub,
    item: ItemRef,
    event: AnkiDue,
): Promise<void> {
    const { review } = event;
    if (review.streak <= 0) {
        await setStreak(review.id, 1);
        await setStreak(review.id, 0);
    } else {
        await setStreak(review.id, review.streak - 1);
    }
    const unread = (why: string) =>
        `stage ${review.streak} → ?, next_review ${review.nextReview} → ? (after: couldn't read (${why}))`;
    const change = await fetchReviewsFor([item]).then(
        ([now]) =>
            now
                ? `stage ${review.streak} → ${now.streak}, next_review ${review.nextReview} → ${now.nextReview}`
                : unread("not in the reviews"),
        (error: unknown) => unread(messageOf(error)),
    );
    console.info(
        `[bunpro-fsrs] made due: ${stub.name} (review ${review.id}) ${change}, now ${new Date().toISOString()}`,
    );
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
    event: AnkiNew,
): Promise<boolean> {
    const now = (await readStubs([stub.cardId])).at(0);
    if (now?.cardType !== 0) return false;
    await removeReview(event.review.id, item);
    await writeCounts(stub.noteId, { studied: 0, misses: 0 });
    return true;
}

/**
 * Adds the removed item back to reviews (stage 0, due now) and parks it if
 * Anki isn't due for it. Returns where it is now, for the notice. Bunpro's
 * counts are recorded as the stub's, whatever they are after the removal: if
 * they dropped, the next sync would take it for a reset on Bunpro.
 */
export async function handleAddBack(
    stub: Stub,
    item: ItemRef,
    event: AddBack,
): Promise<string> {
    await addReview(item);
    const review = (await fetchReviewsFor([item])).at(0);
    if (!review)
        throw new Error(
            "Bunpro doesn't show the item in its reviews after adding it.",
        );
    await writeCounts(stub.noteId, countsOf(review));
    const { park } = event;
    if (!park) return "stage 0, due now";
    await repark(item, review.id, park.stage);
    return parkedAt(stub, park.stage, park.wanted);
}

/** Where a parked item is: "stage 5, due in Anki Dec 20, 2026". */
function parkedAt(stub: Stub, stage: number, wanted: number | null): string {
    const at = `stage ${stage}`;
    if (wanted === null) return at;
    // A suspended or buried card's due date means nothing: it isn't coming.
    const blocked = blockedBy(stub.queue);
    return `${at}, ${blocked ? `${blocked} in Anki` : `due in Anki ${formatDay(wanted)}`}`;
}

/** Re-parks the item at its interval's stage; the entry for the moved list. */
export async function handlePark(
    stub: Stub,
    item: ItemRef,
    event: Park,
): Promise<string> {
    const stage = await repark(item, event.review.id, event.stage);
    return `${stub.name} → ${parkedAt(stub, stage, event.wanted)}`;
}
