/**
 * The Log's entries, one for each item and event: "<item>: <change>. Reason:
 * <reason>." Their texts are all here, and pure: the callers say what happened.
 */
import { type AnkiDay, cardStatsOf, type Stub } from "@/anki/stubs";
import type { ItemRef, ReviewState } from "@/bunpro/items";
import type {
    CardStats,
    Change,
    Experiments,
    ItemStats,
    Recover,
    Side,
    StoredAnswer,
} from "@/storage";
import { messageOf, plural, when } from "@/util";

import { MoveError } from "./events";

/** Why a card can't be answered in Anki (see blockedBy). */
type Blocked = "suspended" | "buried" | null;

const gradeName = (grade: 1 | 3) => (grade === 3 ? "Good" : "Again");

/** A message used inside a sentence loses its full stop. */
const clause = (text: string) => text.replace(/\.$/, "");

/** A reason that already ends a sentence keeps its own mark. */
const sentence = (text: string) => (/[.?!]$/.test(text) ? text : `${text}.`);

const entry = (name: string, change: string, reason: string) =>
    `${name}: ${change}. Reason: ${sentence(reason)}`;

/** An entry's statistics: none for a stub that names no item. */
export const itemStats = (
    item: ItemRef | null,
    reviewId: number,
    review: Side<ReviewState>,
    card: Side<CardStats>,
): ItemStats[] =>
    item
        ? [{ item: { type: item.type, id: item.id }, reviewId, review, card }]
        : [];

/** For an event that leaves the stub's card as it was read. */
export const stubStats = (
    stub: Stub,
    review: Side<ReviewState>,
    today: AnkiDay | null,
): ItemStats[] =>
    itemStats(stub.item, stub.reviewId, review, {
        before: cardStatsOf(stub, today),
    });

/** For a move on Bunpro, which leaves the card as it was. */
export const moveStats = (
    { item, reviewId, before, after }: Change,
    card: CardStats | null,
): ItemStats[] =>
    itemStats(item, reviewId, { before, after }, { before: card });

/** A change the script made to an item on Bunpro, whose state before it is known. */
export type Moved = Change & { before: ReviewState };

/** Why the item was moved on Bunpro. */
export type Why =
    | { why: "ankiDue"; interval: number }
    | {
          why: "park";
          stage: number;
          interval: number;
          blocked: Blocked;
          /** Set again as its date was before Anki's due date, this (ms). */
          dueAt?: number | undefined;
      }
    /** `moved`: moved on from stage 0, where it comes back. */
    | { why: "addBack"; moved: boolean; blocked: Blocked }
    | { why: "ankiNew" }
    /** Only the first stage change of the move to `stage` went through. */
    | { why: "halfway"; stage: number; error: string };

const stageOf = (review: ReviewState | null) => review?.streak ?? "?";

/** The next review: its date and time, "none", or "?" if the state isn't known. */
function dateOf(review: ReviewState | null): string {
    if (!review) return "?";
    return review.nextReview === null
        ? "none"
        : when(Date.parse(review.nextReview));
}

const inAnki = (blocked: Blocked) =>
    blocked ? ` (its card is ${blocked} in Anki)` : "";

const intervalIs = (interval: number) => `its Anki interval is ${interval} d`;

/**
 * Due on Bunpro though not in Anki, at another stage than its interval gives,
 * or both; else dated before Anki's due date.
 */
function parkReason(
    before: ReviewState,
    { stage, interval, dueAt }: Extract<Why, { why: "park" }>,
): string {
    if (dueAt !== undefined) return `due in Anki ${when(dueAt)}`;
    const due =
        before.nextReview === null ||
        Date.parse(before.nextReview) <= Date.now();
    if (!due) return intervalIs(interval);
    return before.streak === stage
        ? "not due in Anki"
        : `not due in Anki, where its interval is ${interval} d`;
}

/** Made due, or, already due on Bunpro, moved to its interval's stage. */
function dueReason({ nextReview }: ReviewState, interval: number): string {
    return nextReview !== null && Date.parse(nextReview) <= Date.now()
        ? intervalIs(interval)
        : "due in Anki";
}

/** Every move on Bunpro. */
export function moveEntry(
    name: string,
    { before, after }: Moved,
    why: Why,
): string {
    const moved = `stage ${before.streak} → ${stageOf(after)}, next review ${dateOf(before)} → ${dateOf(after)}`;
    switch (why.why) {
        case "ankiDue":
            return entry(name, moved, dueReason(before, why.interval));
        case "park":
            return entry(
                name,
                moved,
                parkReason(before, why) + inAnki(why.blocked),
            );
        case "addBack": {
            const stage = why.moved
                ? `${before.streak} → ${stageOf(after)}`
                : stageOf(after);
            return entry(
                name,
                `added back to Bunpro reviews, stage ${stage}, next review ${dateOf(after)}`,
                `it isn't new in Anki${inAnki(why.blocked)}`,
            );
        }
        case "ankiNew":
            return entry(
                name,
                `removed from Bunpro reviews, was stage ${before.streak}, next review ${dateOf(before)}`,
                "it's new in Anki",
            );
        case "halfway":
            return entry(
                name,
                moved,
                `moving it to stage ${why.stage} failed halfway (${clause(why.error)})`,
            );
    }
}

export const notSyncedEntry = (name: string, reason: string) =>
    entry(name, "not synced", reason);

/** A move or a request for the item that failed; with `change`, part of the move was made. */
export function failureEntry(
    name: string,
    error: unknown,
): { text: string; change?: Change } {
    if (!(error instanceof MoveError))
        return { text: notSyncedEntry(name, messageOf(error)) };
    const { stage, change, message } = error;
    if (!change)
        return { text: entry(name, `not moved to stage ${stage}`, message) };
    const why = { why: "halfway", stage, error: message } as const;
    return { text: moveEntry(name, change, why), change };
}

export const notBridgedEntry = (name: string, reason: string) =>
    entry(name, "not bridged", reason);

export const notUnbridgedEntry = (name: string, reason: string) =>
    entry(name, "not unbridged", reason);

export const notRecoveredEntry = (name: string, reason: string) =>
    entry(name, "not recovered", reason);

/** Whether the card is due on Anki's today or before. */
const dueByToday = (due: number, today: AnkiDay | null) =>
    today !== null && due < today.nextDayAt;

/** "due today in Anki", "due in Anki <date and time>", or "due ? in Anki". */
function dueIn(due: number | null, today: AnkiDay | null): string {
    if (due === null) return "due ? in Anki";
    return dueByToday(due, today)
        ? "due today in Anki"
        : `due in Anki ${when(due)}`;
}

/** A stub made by hand, with the card it started with. */
export const bridgedEntry = (
    name: string,
    stage: number,
    { due, interval }: CardStats,
    today: AnkiDay | null,
) =>
    entry(
        name,
        `bridged at stage ${stage}, ${dueIn(due, today)}, interval ${interval} d`,
        "you bridged it",
    );

/** A lesson's stub is always a new card. */
export const lessonBridgedEntry = (name: string, stage: number) =>
    entry(
        name,
        `bridged at stage ${stage}, new in Anki`,
        "lesson done on Bunpro",
    );

/** What the card about to be deleted was. */
function cardWas(
    { type, due, interval }: CardStats,
    today: AnkiDay | null,
): string {
    if (type !== "review") return `was ${type} in Anki`;
    return `was ${dueIn(due, today)}, interval ${interval} d`;
}

/** What isn't known (null) is left out. */
export function unbridgedEntry(
    name: string,
    stage: number | null,
    card: CardStats | null,
    today: AnkiDay | null,
): string {
    const at = stage === null ? "" : ` at stage ${stage}`;
    const was = card ? `, ${cardWas(card, today)}` : "";
    return entry(name, `unbridged${at}${was}`, "you unbridged it");
}

/** A lesson's write-up couldn't be bridged: said with what to do about it. */
export const lessonNotBridgedEntry = (name: string, error: unknown) =>
    notBridgedEntry(
        name,
        `${clause(messageOf(error))}; bridge it from its page`,
    );

/** A deck's stubs made: one entry, as nothing changed on Bunpro. */
export function deckBridgedEntry(
    title: string,
    created: number,
    skipped: number,
): string {
    const already =
        skipped > 0
            ? `, ${skipped} ${skipped === 1 ? "was" : "were"} already bridged`
            : "";
    return `${title}: bridged ${plural(created, "item")}${already}.`;
}

/** A deck's stubs deleted: one entry too. */
export const deckUnbridgedEntry = (title: string, stubs: number) =>
    `${title}: unbridged ${plural(stubs, "item")}.`;

export const deckStoppedEntry = (
    title: string,
    created: number,
    error: unknown,
) =>
    `${title}: bridging stopped after ${plural(created, "item")}: ${messageOf(error)}`;

/**
 * The texts that start with a deck's title, or may: a deck's failed unbridging
 * reads like an item's. Matched past the title, which may contain ": ".
 */
const DECK_TEXTS = [
    /: bridged \d+ items?(, \d+ (was|were) already bridged)?\.$/,
    /: unbridged \d+ items?\.$/,
    /: bridging stopped after \d+ items?: /,
    /: not unbridged\. Reason: /,
];

/** The item's title an entry about one item starts with; null if it may not. */
export function entryTitle(text: string): string | null {
    const end = text.indexOf(": ");
    if (end <= 0 || DECK_TEXTS.some((deck) => deck.test(text))) return null;
    return text.slice(0, end);
}

/** The user linked a deck; `replaced`: the deck linked until then, if any. */
export function linkedEntry(deckId: number, replaced: number | null): string {
    let after = "";
    if (replaced === deckId) after = " again";
    else if (replaced !== null) after = ` instead of did:${replaced}`;
    return `Linked to Anki deck did:${deckId}${after}.`;
}

/** The user unlinked a deck; `dropped`: the answers still waiting for it. */
export function unlinkedEntry(deckId: number, dropped: number): string {
    const waited =
        dropped > 0
            ? ` ${plural(dropped, "answer")} waiting for Anki ${dropped === 1 ? "was" : "were"} dropped.`
            : "";
    return `Unlinked from Anki deck did:${deckId}. Its stubs stay in Anki.${waited}`;
}

/** The ways of recovering answers given elsewhere: which, and what each loses. */
const SWITCHES: Record<keyof Experiments, readonly [string, string]> = {
    wrapups: ["from unfinished wrap-ups", "Exact times of misses are lost."],
    lastSession: [
        "from the last session",
        "Exact times and repeated misses are lost.",
    ],
    last24h: [
        "from the last 24 hours",
        "Exact times and repeated misses are lost.",
    ],
    older: ["older than 24 hours", "Exact times, number and order are lost."],
};

/** Each switch as Settings shows it, under "Recover answers given elsewhere". */
export const EXPERIMENTS = (
    ["wrapups", "lastSession", "last24h", "older"] as const
).map((key) => {
    const [which, loses] = SWITCHES[key];
    const name = which.charAt(0).toUpperCase() + which.slice(1);
    return [key, name, loses] as const;
});

/** Answers left out as the switch for their source is off. */
function notSentEntry(
    name: string,
    source: keyof Experiments,
    grades: readonly (1 | 3)[],
): string {
    return entry(
        name,
        `${plural(grades.length, "answer")} not sent to Anki (${grades.map(gradeName).join(", ")})`,
        `"Recover answers ${SWITCHES[source][0]}" is off in Experiments`,
    );
}

/** An answer a suspended or buried stub didn't take. */
export const blockedEntry = (
    name: string,
    grade: 1 | 3,
    blocked: "suspended" | "buried",
) =>
    entry(
        name,
        `${gradeName(grade)} not sent to Anki`,
        `its card is ${blocked}; ${blocked === "suspended" ? "unsuspend" : "unbury"} it to keep it in step`,
    );

/** An answer that waits, and why. */
export const heldEntry = (name: string, grade: 1 | 3, reason: string) =>
    entry(name, `${gradeName(grade)} not sent to Anki yet`, reason);

/** What the card is: "review, 3 d", "relearning, next step 12/25/26, 02:48 PM". */
function describeState({ type, interval, due }: CardStats): string {
    const next =
        type === "review"
            ? `, ${interval} d`
            : due !== null
              ? `, next step ${when(due)}`
              : "";
    return `${type}${next}`;
}

/** An answer Anki took, with the card as it left it, or why that couldn't be read. */
export function answerEntry(
    name: string,
    grade: 1 | 3,
    card: CardStats | { error: unknown },
    reason: string,
): string {
    const state =
        "error" in card
            ? `? (couldn't read the card: ${clause(messageOf(card.error))})`
            : describeState(card);
    return entry(name, `${gradeName(grade)} sent to Anki → ${state}`, reason);
}

/** The older answers, told by the totals alone. */
function olderReason(
    { reviews, missed }: { reviews: number; missed?: number | undefined },
    timesStudied: number,
    recovered: string,
): string {
    const one = reviews === 1;
    let counts = "";
    if (missed !== undefined) {
        const tally = one
            ? [missed > 0 ? "Missed" : "Correct"]
            : [
                  reviews > missed ? `${reviews - missed} Correct` : "",
                  missed > 0 ? `${missed} Missed` : "",
              ].filter(Boolean);
        counts = ` (${tally.join(", ")})`;
    }
    const lost = one
        ? "; time unknown"
        : ", sent as one; times and order unknown";
    // Past 100 answers accuracy, a whole percent, can't pin the miss count.
    const caveat =
        timesStudied > 100
            ? " You've reviewed this over 100 times, so the Missed count may not be accurate."
            : "";
    return `${plural(reviews, "review")} on another device, older than 24 hours${counts}${lost}${recovered}.${caveat}`;
}

/** Why the answer is sent: `passed` says Anki held Agains for the attempt it closes. */
export function answerReason(
    { grade, lesson, fromLesson, review, source, recovered }: StoredAnswer,
    passed: boolean,
): string {
    if (lesson) return "read the lesson";
    if (fromLesson)
        return grade === 1
            ? "Missed in the lesson quiz"
            : "finished the lesson on Bunpro";
    const again = recovered ? ", recovered from the Log" : "";
    if (source?.kind === "older")
        return olderReason(source, review?.timesStudied ?? 0, again);
    if (source?.kind === "wrapup")
        return `Missed on another device, still in wrap-up; exact time unknown${again}`;
    let verb = "Missed";
    if (grade === 3) verb = passed ? "passed its wrap-up" : "answered Correct";
    if (source) {
        const span =
            source.kind === "last24h"
                ? "the last 24 hours"
                : "the last session";
        return `${verb} on another device in ${span}; exact time unknown${again}`;
    }
    // Only an answer found elsewhere is stored with Bunpro's state (1.0.x
    // didn't say more about it).
    return `${verb} on ${review ? "another device" : "Bunpro"}`;
}

export interface SyncReport {
    kind: "ok" | "warn" | "error";
    text: string;
    /** The item the report is about, if any: `changed` if it tells of a change. */
    about?: { name: string; changed: boolean };
}

/** How many reports about items Settings shows before pointing to the Log. */
const SHOWN = 5;

/**
 * A manual sync's reports as Settings shows them: there can be hundreds, so
 * the changes are only counted and the other items' reports cut short.
 */
export function summarize(reports: readonly SyncReport[]): SyncReport[] {
    const changed = new Set<string>();
    const shown: SyncReport[] = [];
    const more: SyncReport["kind"][] = [];
    let items = 0;
    for (const report of reports) {
        if (report.about?.changed) changed.add(report.about.name);
        else if (report.about && ++items > SHOWN) more.push(report.kind);
        else shown.push(report);
    }
    if (more.length > 0)
        shown.push({
            kind:
                (["error", "warn"] as const).find((k) => more.includes(k)) ??
                "ok",
            text: `and ${more.length} more: see the Log.`,
        });
    if (changed.size > 0)
        shown.push({
            kind: "ok",
            text: `Changed ${plural(changed.size, "item")}: see the Log.`,
        });
    return shown;
}

/** What handle.ts found that the Log tells, besides moves. */
export type Notice =
    | { kind: "replaced" }
    | { kind: "reset" }
    | {
          kind: "notSent";
          source: keyof Experiments;
          grades: (1 | 3)[];
          /** What its Recover button needs. */
          recover: Recover;
      };

export function noticeReport(
    name: string,
    notice: Notice,
): SyncReport & { recover?: Recover } {
    const about = { name, changed: notice.kind === "replaced" };
    switch (notice.kind) {
        case "replaced":
            return {
                kind: "ok",
                text: entry(
                    name,
                    "its stub follows another Bunpro review",
                    "Bunpro gave the item a new review",
                ),
                about,
            };
        case "reset":
            return {
                kind: "warn",
                text: entry(
                    name,
                    "Anki schedule kept",
                    "reset on Bunpro; to start over, reset its card in Anki",
                ),
                about,
            };
        case "notSent":
            return {
                kind: "ok",
                text: notSentEntry(name, notice.source, notice.grades),
                about,
                recover: notice.recover,
            };
    }
}
