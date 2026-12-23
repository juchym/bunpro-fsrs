/**
 * The wording of the notices for answers found by syncing, one for each source
 * (an Experiments switch) that had any. Shared by forward.ts, which tells what
 * it sent, and handle.ts, which tells what was left out when nothing was sent.
 */
import { countsOf } from "@/anki/stubs";
import type { ReviewState } from "@/bunpro/items";
import type { FoundPart, Recover, StoredAnswer } from "@/storage";
import { plural } from "@/util";

/** The grades of answers sent, as "Good; Again, Good": a miss is Again, then Good for its wrap-up. */
export function told(grades: readonly (1 | 3)[]): string {
    const answers: string[] = [];
    for (let i = 0; i < grades.length; i++) {
        const miss = grades[i] === 1;
        answers.push(miss ? "Again, Good" : "Good");
        if (miss) i++;
    }
    return answers.join("; ");
}

type FoundSources = NonNullable<NonNullable<StoredAnswer["found"]>["sources"]>;

/** How many reviews a notice lists one by one; more are told as counts. */
const LISTED_REVIEWS = 3;

/** "2 Correct, 1 Missed": a zero part left out. */
function tally(correct: number, missed: number): string {
    return [
        correct > 0 ? `${correct} Correct` : "",
        missed > 0 ? `${missed} Missed` : "",
    ]
        .filter(Boolean)
        .join(", ");
}

/** Whether each review was correct, oldest first; from the grades if it wasn't stored (a miss is Again, then Good). */
function correctness({ reviews, grades }: FoundPart): boolean[] {
    if (reviews) return reviews;
    const flags: boolean[] = [];
    for (let i = 0; i < grades.length; i++) {
        const miss = grades[i] === 1;
        flags.push(!miss);
        if (miss) i++;
    }
    return flags;
}

/** What a source sent, as its own sentence; or, if its switch is off, that it was ignored. */
function outcome({ sent, grades }: FoundPart): string {
    return sent > 0
        ? `Sent ${plural(grades.length, "answer")} not yet in Anki (${told(grades)}).`
        : "Ignored: turned off in Experiments.";
}

/** One of Bunpro's history lists: its reviews, what that list loses, and what was done. */
function historyNotice(
    part: FoundPart,
    source: "last24h" | "lastSession",
): string {
    const n = part.sent || part.left;
    const flags = correctness(part);
    const reviews =
        flags.length > LISTED_REVIEWS
            ? tally(
                  flags.filter(Boolean).length,
                  flags.filter((c) => !c).length,
              )
            : flags.map((c) => (c ? "Correct" : "Missed")).join(", ");
    const what =
        source === "last24h" ? "the last 24 hours" : "the last session";
    const lost = `${n > 1 ? "their exact times" : "its exact time"} and repeated misses unknown`;
    return `${part.sent > 0 ? "Recovered" : "Detected"} ${plural(n, "review")} from ${what} (${reviews}); ${lost}. ${outcome(part)}`;
}

/**
 * The older answers (those the history doesn't reach), told by the totals
 * alone: how many of them were misses. Past 100 answers accuracy, a whole
 * percent, can't pin that count.
 */
function olderNotice(part: FoundPart, overHundred: boolean): string {
    const n = part.sent || part.left;
    const { missed } = part;
    const counts =
        missed === undefined ? "" : ` (${tally(n - missed, missed)})`;
    const lost = `${n > 1 ? "their times, order" : "its time"} and number of repeated misses unknown`;
    const caveat = overHundred
        ? " You've reviewed this over 100 times, so the Missed count may not be accurate."
        : "";
    return `${part.sent > 0 ? "Recovered" : "Detected"} ${plural(n, "review")} older than 24 hours${counts}; ${lost}.${caveat} ${outcome(part)}`;
}

/** A notice; with `recover`, it tells of answers that can still be sent. */
export interface FoundNotice {
    text: string;
    recover?: Recover;
}

/** What recovering ignored answers of the review needs, whichever way they were found. */
export const ignoredOf = (name: string, review: ReviewState) => ({
    reviewId: review.id,
    item: review.item,
    name,
    counts: countsOf(review),
});

/**
 * Tells answers found by syncing, one notice for each source (an Experiments
 * switch) that had any, whether sent or left out.
 */
export function foundNotices(
    sources: FoundSources,
    review: ReviewState | undefined,
    name: string,
): FoundNotice[] {
    const overHundred = (review?.timesStudied ?? 0) > 100;
    const notices: FoundNotice[] = [];
    for (const source of ["lastSession", "last24h", "older"] as const) {
        const part = sources[source];
        if (part.sent === 0 && part.left === 0) continue;
        const text =
            source === "older"
                ? olderNotice(part, overHundred)
                : historyNotice(part, source);
        notices.push({
            text,
            ...(part.left > 0 && review
                ? {
                      recover: {
                          ...ignoredOf(name, review),
                          kind: "found",
                          source,
                          part,
                      },
                  }
                : {}),
        });
    }
    return notices;
}

/** Misses given elsewhere that are still in wrap-up, each an Again; sent, or ignored as their switch is off. */
export function wrapupNotice(misses: number, sent: boolean): string {
    const lost = misses === 1 ? "its exact time" : "their exact times";
    const what = `${plural(misses, "miss", "misses")} still in wrap-up from a review started on another device; ${lost} unknown.`;
    if (!sent) return `Detected ${what} Ignored: turned off in Experiments.`;
    const grades = Array<string>(misses).fill("Again").join(", ");
    return `Recovered ${what} Sent ${plural(misses, "answer")} not yet in Anki (${grades}).`;
}
