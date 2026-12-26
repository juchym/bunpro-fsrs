/**
 * Script settings in Tampermonkey's storage (the waiting answers, send and
 * in-flight markers are in IndexedDB: queueDb.ts; the Log too: logDb.ts). Anki
 * stays the source of truth.
 */
import * as z from "@/schema";
import {
    GM_addValueChangeListener,
    GM_deleteValue,
    GM_getValue,
    GM_info,
    GM_removeValueChangeListener,
    GM_setValue,
} from "$";

import type { ReviewState } from "@/bunpro/items";
import { REVIEWABLE_TYPES } from "@/bunpro/reviews";
import type { StageRule } from "@/bunpro/stages";
import { logDatabase } from "@/logDb";
import {
    allEntries,
    clearStore,
    deleteEntries,
    getEntry,
    putAndDelete,
    putEntry,
} from "@/queueDb";
import { messageOf } from "@/util";

/** The stored value under `key` if it matches `schema`, else `fallback`. */
function load<S extends z.ZodMiniType, F>(
    key: string,
    schema: S,
    fallback: F,
): z.infer<S> | F {
    const parsed = schema.safeParse(GM_getValue<unknown>(key, null));
    return parsed.success ? parsed.data : fallback;
}

const AnkiLinkSchema = z.object({
    deckId: z.number(),
    deckName: z.string(),
    noteTypeId: z.number(),
    noteTypeName: z.string(),
    linkedAt: z.string(),
    /** The Bunpro account the stubs belong to (missing in links before 0.1.3). */
    bunproUserId: z.optional(z.number()),
    bunproUsername: z.optional(z.string()),
});
export type AnkiLink = z.infer<typeof AnkiLinkSchema>;

const LINK_KEY = "ankiLink";

export const loadLink = (): AnkiLink | null =>
    load(LINK_KEY, AnkiLinkSchema, null);

/** Dispatched on `window` when a link is saved or removed, so open panels can reload. */
const LINK_EVENT = "bunpro-fsrs:linked";

/** What syncing remembers belongs to a link: the next one starts from nothing. */
function forgetSyncMemory(): void {
    lastSyncRunAt.save(0);
    lastFullSyncAt.save(0);
    syncFailure.save(null);
    reportedProblems.save([]);
    ignoredWrapups.save([]);
}

/**
 * Saves the link. `quiet` is for adding to the same link (its account): what
 * syncing remembers stays, and open panels aren't told.
 */
export function saveLink(link: AnkiLink, { quiet = false } = {}): void {
    GM_setValue(LINK_KEY, link);
    if (quiet) return;
    forgetSyncMemory();
    window.dispatchEvent(new Event(LINK_EVENT));
}

/** Unlink: forget the deck and any answers still waiting for it. */
export async function clearLink(): Promise<void> {
    GM_setValue(LINK_KEY, null);
    try {
        await clearAnswers();
        await clearSendings();
        await clearInflight();
    } finally {
        // The link is gone even if the queue couldn't be cleared.
        forgetSyncMemory();
        window.dispatchEvent(new Event(LINK_EVENT));
    }
}

/** Calls `onChange` whenever a link is saved or removed in this tab; returns the unsubscribe. */
export function onLinkChanged(onChange: () => void): () => void {
    window.addEventListener(LINK_EVENT, onChange);
    return () => window.removeEventListener(LINK_EVENT, onChange);
}

/** A lesson item and its quiz misses, carried with its waiting answer. */
const LessonSchema = z.object({
    type: z.enum(REVIEWABLE_TYPES),
    id: z.number(),
    title: z.string(),
    slug: z.string(),
    misses: z.number(),
});
export type Lesson = z.infer<typeof LessonSchema>;

/** Bunpro's state of a review, as `ReviewState` (bunpro/items.ts). */
const ReviewStateSchema = z.object({
    id: z.number(),
    item: z.object({ type: z.enum(REVIEWABLE_TYPES), id: z.number() }),
    streak: z.number(),
    nextReview: z.nullable(z.string()),
    timesStudied: z.number(),
    accuracy: z.number(),
    recurringMastered: z.boolean(),
    updatedAt: z.nullable(z.number()),
    // Answers stored before this field existed lack it (readAnswer gives null).
    startedAt: z.optional(z.nullable(z.number())),
    // Likewise (readAnswer gives 0).
    pendingMisses: z.optional(z.number()),
    // Likewise (readAnswer gives false).
    fsrs: z.optional(z.boolean()),
});

/** Anki's grades: Again = 1, Good = 3. */
const GradeSchema = z.union([z.literal(1), z.literal(3)]);

/**
 * What waits in the queue's storage (queueDb.ts) for an answer; `v` is the
 * entry's format version.
 */
const FORMAT = 1;
/** What one way of recovering answers (an Experiments switch) did for a group found by syncing. */
const FoundPartSchema = z.object({
    /** How many Bunpro reviews it sent (the older ones collapse into one review). */
    sent: z.number(),
    /** How many reviews it left out, as its switch is off. */
    left: z.number(),
    /** The answers sent (or that would be, if its switch is off) as grades, in order: a miss is Again, then Good. */
    grades: z.array(GradeSchema),
    /**
     * For the reviews of a history list: whether each was answered correctly,
     * oldest first (lacking in answers stored before it was added).
     */
    reviews: z.optional(z.array(z.boolean())),
    /** For the older reviews: how many were misses (lacking in answers stored before it was added). */
    missed: z.optional(z.number()),
});
export type FoundPart = z.infer<typeof FoundPartSchema>;

const StoredAnswerSchema = z.object({
    v: z.literal(FORMAT),
    reviewId: z.number(),
    grade: GradeSchema,
    /**
     * When it was captured here, or given elsewhere as Bunpro's history tells
     * it, to the hour (ms): sorts the queue and keys the answer.
     */
    at: z.number(),
    /** Bunpro's state of the review when known: the counts written are exact. */
    review: z.optional(ReviewStateSchema),
    /**
     * For the first answer of a lesson: the item and its quiz misses, as the
     * capturing tab saw them, so any tab sending it can bridge the lesson.
     */
    lesson: z.optional(LessonSchema),
    /**
     * For a lesson's later answers: Bunpro counts one for all of them, so they
     * aren't checked for repeats (forward.ts).
     */
    fromLesson: z.optional(z.boolean()),
    /**
     * Which way of recovering answers given elsewhere made this one (none: it
     * was given in this browser, or 1.0.x stored it). `older`: the reviews the
     * one answer stands for, and how many of them were misses.
     */
    source: z.optional(
        z.union([
            z.object({ kind: z.enum(["lastSession", "last24h", "wrapup"]) }),
            z.object({
                kind: z.enum(["older"]),
                reviews: z.number(),
                missed: z.optional(z.number()),
            }),
        ]),
    ),
    /** Sent with the Log's Recover button. */
    recovered: z.optional(z.boolean()),
    /**
     * Only 1.0.x wrote it, on the last answer of a group found by syncing:
     * what its `sources` left out is still told when that answer is sent.
     */
    found: z.optional(
        z.object({
            answered: z.number(),
            fromHistory: z.number(),
            skipped: z.optional(z.number()),
            sources: z.optional(
                z.object({
                    last24h: FoundPartSchema,
                    lastSession: FoundPartSchema,
                    older: FoundPartSchema,
                }),
            ),
        }),
    ),
});
/** An answer not yet taken by Anki (see forwardAnswer). */
export type StoredAnswer = Omit<
    z.infer<typeof StoredAnswerSchema>,
    "v" | "review"
> & { review?: ReviewState };

/** The answer an entry holds, or null if it isn't a readable one. */
function readAnswer(raw: unknown): StoredAnswer | null {
    const parsed = StoredAnswerSchema.safeParse(raw);
    if (!parsed.success) return null;
    const { v: _, review, ...answer } = parsed.data;
    return review
        ? {
              ...answer,
              review: {
                  ...review,
                  startedAt: review.startedAt ?? null,
                  pendingMisses: review.pendingMisses ?? 0,
                  fsrs: review.fsrs ?? false,
              },
          }
        : answer;
}

/** Only the entry's format version, to tell a newer script's entry from a broken one. */
const EntryVersionSchema = z.object({ v: z.number() });

/** Whether a newer script version wrote the entry: not ours to read or delete. */
function fromNewerVersion(raw: unknown): boolean {
    const entry = EntryVersionSchema.safeParse(raw);
    return entry.success && entry.data.v > FORMAT;
}

/**
 * An answer's key in the store: one entry per answer, so a tab saving one
 * never rewrites the others.
 */
export const answerKey = ({
    reviewId,
    at,
}: Pick<StoredAnswer, "reviewId" | "at">) => `answer:${reviewId}:${at}`;

const answerEntry = (answer: StoredAnswer) => ({
    store: "answers" as const,
    key: answerKey(answer),
    value: { v: FORMAT, ...answer },
});

/** Stores the answer under its own key, reading nothing. */
export const saveAnswer = (answer: StoredAnswer): Promise<void> =>
    putEntry("answers", answerKey(answer), { v: FORMAT, ...answer });

/**
 * Stores the answers an answer request made and deletes the request's
 * in-flight marker, in one transaction: there is no moment with neither.
 */
export const saveAnswersAndEndFlight = (
    answers: readonly StoredAnswer[],
    token: string,
): Promise<void> =>
    putAndDelete(answers.map(answerEntry), { store: "inflight", key: token });

/**
 * Every waiting answer, oldest first. An entry that can't be read is deleted;
 * one from a newer script version is skipped and left for it.
 */
export async function loadAnswers(): Promise<StoredAnswer[]> {
    const found: StoredAnswer[] = [];
    const unreadable: IDBValidKey[] = [];
    for (const [key, raw] of await allEntries("answers")) {
        const answer = readAnswer(raw);
        if (answer) found.push(answer);
        else if (!fromNewerVersion(raw)) unreadable.push(key);
    }
    if (unreadable.length > 0) await deleteEntries("answers", unreadable);
    // The store lists its entries by key, and the sort is stable: ties in
    // `at` stay in key order.
    return found.sort((x, y) => x.at - y.at);
}

export const deleteAnswer = (answer: StoredAnswer): Promise<void> =>
    deleteEntries("answers", [answerKey(answer)]);

/** Drops waiting answers for reviews whose stubs were deleted. */
export async function dropAnswers(
    reviewIds: ReadonlySet<number>,
): Promise<void> {
    const dropped = (await loadAnswers()).filter((answer) =>
        reviewIds.has(answer.reviewId),
    );
    await deleteEntries("answers", dropped.map(answerKey));
}

/** Forgets every waiting answer, and any list an older script version left. */
export async function clearAnswers(): Promise<void> {
    await clearStore("answers");
    GM_deleteValue(LEGACY_ANSWERS_KEY);
}

/**
 * What a send to a stub card is about to do, written before the answer
 * goes to Anki and deleted once the send is settled (see sending.ts). If it's
 * still there later, the send was cut short and Anki's review log says how far
 * it got. Markers are per browser: another browser's sync can still send an
 * answer whose counts never got written here.
 */
const SendingCountsSchema = z.object({
    studied: z.number(),
    misses: z.number(),
});

const SendingSchema = z.object({
    v: z.literal(FORMAT),
    /** When the send began (ms): Anki's review-log IDs are the times it took the answer. */
    at: z.number(),
    /** The grade the send gives. */
    grade: GradeSchema,
    /** The counts to write once the grade is taken; null if the send writes none. */
    counts: z.nullable(SendingCountsSchema),
    /** The waiting answer this send came from (its key), if any. */
    answerKey: z.optional(z.string()),
});
export type Sending = Omit<z.infer<typeof SendingSchema>, "v">;

export const saveSending = (cardId: number, sending: Sending): Promise<void> =>
    putEntry("sending", cardId, { v: FORMAT, ...sending });

/**
 * The card's marker. One that can't be read is deleted; one from a newer
 * script version is left for it, and reads as none.
 */
export async function loadSending(cardId: number): Promise<Sending | null> {
    const raw = await getEntry("sending", cardId);
    if (raw === undefined) return null;
    const parsed = SendingSchema.safeParse(raw);
    if (parsed.success) {
        const { v: _, ...sending } = parsed.data;
        return sending;
    }
    if (!fromNewerVersion(raw)) await deleteSending(cardId);
    return null;
}

export const deleteSending = (cardId: number): Promise<void> =>
    deleteEntries("sending", [cardId]);

/** Forgets every marker (with the link: the cards are no longer ours to send to). */
const clearSendings = (): Promise<void> => clearStore("sending");

/**
 * An answer request on its way to Bunpro, written before the request goes out
 * and deleted once it is answered (with the answer's own entry, if it was
 * taken). Until then Bunpro may already count the answer while this browser
 * has none queued: syncing leaves the review alone. Its tab holds a Web Lock
 * for as long as the page lives; with no lock held the tab is gone, the
 * marker abandoned.
 */
const InflightSchema = z.object({
    v: z.literal(FORMAT),
    token: z.string(),
    reviewId: z.number(),
    /** The tab that sent the request (see bridge/inflight.ts). */
    tab: z.string(),
    /** When the request was about to go out (ms). */
    at: z.number(),
});
export type Inflight = Omit<z.infer<typeof InflightSchema>, "v">;

export const saveInflight = (marker: Inflight): Promise<void> =>
    putEntry("inflight", marker.token, { v: FORMAT, ...marker });

/** The markers. One that can't be read is deleted; one from a newer script version is skipped. */
export async function loadInflight(): Promise<Inflight[]> {
    const found: Inflight[] = [];
    const unreadable: IDBValidKey[] = [];
    for (const [key, raw] of await allEntries("inflight")) {
        const parsed = InflightSchema.safeParse(raw);
        if (parsed.success) {
            const { v: _, ...marker } = parsed.data;
            found.push(marker);
        } else if (!fromNewerVersion(raw)) unreadable.push(key);
    }
    if (unreadable.length > 0) await deleteEntries("inflight", unreadable);
    return found;
}

export const deleteInflight = (tokens: readonly string[]): Promise<void> =>
    deleteEntries("inflight", tokens);

const clearInflight = (): Promise<void> => clearStore("inflight");

/**
 * Version 0.2.4 and before kept the waiting answers as one shared list in
 * Tampermonkey's storage under this key.
 */
const LEGACY_ANSWERS_KEY = "pendingAnswers";
const LegacyAnswerSchema = z.object({
    reviewId: z.number(),
    correct: z.boolean(),
    at: z.number(),
    lesson: z.optional(LessonSchema),
});

/**
 * Moves the answers of the old list into the queue, then deletes the list.
 * Safe to repeat and to run in two tabs at once (an answer always gets the
 * same key); runs again at every flush, as a tab still running an older
 * script version may write the list until it reloads. If the queue can't be
 * written the list stays.
 */
export async function adoptLegacyAnswers(): Promise<void> {
    const list = GM_getValue<unknown>(LEGACY_ANSWERS_KEY, null);
    if (list === null) return;
    for (const entry of Array.isArray(list) ? list : []) {
        const parsed = LegacyAnswerSchema.safeParse(entry);
        if (!parsed.success) continue;
        const { correct, ...rest } = parsed.data;
        await saveAnswer({ ...rest, grade: correct ? 3 : 1 });
    }
    GM_deleteValue(LEGACY_ANSWERS_KEY);
}

/** Item types whose new lessons are bridged automatically (off unless switched on). */
const AutoBridgeSchema = z.object({
    GrammarPoint: z.boolean(),
    Vocab: z.boolean(),
});
export type AutoBridge = z.infer<typeof AutoBridgeSchema>;

const AUTO_BRIDGE_KEY = "autoBridge";

export const loadAutoBridge = (): AutoBridge =>
    load(AUTO_BRIDGE_KEY, AutoBridgeSchema, {
        GrammarPoint: false,
        Vocab: false,
    });

export function saveAutoBridge(value: AutoBridge): void {
    GM_setValue(AUTO_BRIDGE_KEY, value);
}

/**
 * Switches for recovering answers given elsewhere, each of which loses some
 * of what was given (see handle.ts handleFoundAnswers, wrapupMisses.ts). All
 * on by default; one off means the answers it recovers aren't sent to Anki.
 */
const ExperimentsSchema = z.object({
    wrapups: z.boolean(),
    lastSession: z.boolean(),
    last24h: z.boolean(),
    older: z.boolean(),
});
export type Experiments = z.infer<typeof ExperimentsSchema>;

const EXPERIMENTS_KEY = "experiments";

export const loadExperiments = (): Experiments =>
    load(EXPERIMENTS_KEY, ExperimentsSchema, {
        wrapups: true,
        lastSession: true,
        last24h: true,
        older: true,
    });

export function saveExperiments(value: Experiments): void {
    GM_setValue(EXPERIMENTS_KEY, value);
}

/**
 * A value syncing keeps for every tab: `load` gives `fallback` until one is
 * saved (or if what's stored doesn't fit `schema`).
 */
function stored<T>(key: string, schema: z.ZodMiniType<T>, fallback: T) {
    return {
        load: (): T => load(key, schema, fallback),
        save: (value: T): void => GM_setValue(key, value),
    };
}

/**
 * Which Bunpro stage an item not due in Anki is parked at: "later" (the
 * lowest stage at least as long as Anki's interval) or "earlier" (the highest
 * stage no longer than it); see stageForInterval.
 */
export const stageRule = stored<StageRule>(
    "stageRule",
    z.enum(["later", "earlier"]),
    "later",
);

/** The longest hold of a review session's start that can be set (s). */
export const MAX_SESSION_HOLD_SECONDS = 60;

/**
 * How long, at most, Bunpro's page holds the start of a review session for the
 * script (s; 0: not at all). Read when the page hook is installed (answers.ts).
 */
export const sessionHoldSeconds = stored(
    "sessionHoldSeconds",
    z
        .number()
        .check(z.int(), z.nonnegative(), z.maximum(MAX_SESSION_HOLD_SECONDS)),
    5,
);

/**
 * An Experiments switch: an item made due is raised first and then lowered, so
 * it ends at the stage its Anki interval gives (bridge/handle.ts). Its own key:
 * experiments saved by earlier versions lack it and would fail their schema.
 */
export const keepStage = stored("keepStageWhenDue", z.boolean(), false);

/** When a sync last got an answer from Anki (ms since epoch; 0: never). */
export const lastSyncRunAt = stored("syncLastRun", z.number(), 0);
/** When a full check last got through; the next one is an hour after it. */
export const lastFullSyncAt = stored("syncLastFull", z.number(), 0);
/**
 * Set while syncs fail, until a full check gets through: when the first and the
 * last one failed, and what the Log was told (null: nothing yet; "lasting": a
 * failure that may pass; "changed": Bunpro changed). See syncDue.ts.
 */
export const syncFailure = stored(
    "syncFailure",
    z.nullable(
        z.object({
            since: z.number(),
            last: z.number(),
            told: z.nullable(z.enum(["lasting", "changed"])),
        }),
    ),
    null,
);
/** When Bunpro's review queue was last read (any tab): one read a minute. */
export const lastQueueReadAt = stored("queueLastRead", z.number(), 0);
/**
 * Makes the next quick check read Bunpro's review queue: call it once Bunpro
 * took a change that moves items in it (the script's own, one made on the page,
 * an answer given here), as the kept copy is out of date.
 */
export const queueChanged = (): void => lastQueueReadAt.save(0);
/**
 * Bunpro's review queue as last read, with its ETag: Bunpro answers 304 while
 * the queue is unchanged, which means "use this copy". Saved together so they
 * can't get out of step.
 */
export const queueCache = stored(
    "queueCache",
    z.object({
        etag: z.nullable(z.string()),
        entries: z.array(
            z.object({
                type: z.string(),
                id: z.number(),
                /** ms since epoch. */
                nextReview: z.number(),
            }),
        ),
    }),
    { etag: null, entries: [] },
);
/** Problems automatic syncs already reported ("reviewId:kind"), so each shows once. */
export const reportedProblems = stored<string[]>(
    "syncWarned",
    z.array(z.string()),
    [],
);
/**
 * Misses in wrap-up that syncing told were ignored (their Experiments switch
 * is off), one entry per review; so each is told once.
 */
export const ignoredWrapups = stored(
    "syncIgnoredWrapups",
    z.array(z.object({ reviewId: z.number(), misses: z.number() })),
    [],
);

/**
 * Calls `onChange` whenever one of `keys` is saved, by this tab or another;
 * returns the unsubscribe.
 */
function onSaved(keys: readonly string[], onChange: () => void) {
    const ids = keys.map((key) => GM_addValueChangeListener(key, onChange));
    return () => ids.forEach((id) => GM_removeValueChangeListener(id));
}

const recoverShape = {
    reviewId: z.number(),
    item: z.object({ type: z.enum(REVIEWABLE_TYPES), id: z.number() }),
    /** The stub's name, to tell what became of them. */
    name: z.string(),
    /** Bunpro's counts when the answers were ignored: changed, they aren't sent. */
    counts: z.object({ studied: z.number(), misses: z.number() }),
};

/**
 * What a log entry's Recover button needs to send the answers it says were
 * ignored: those one source found by syncing, or misses still in wrap-up.
 */
const RecoverSchema = z.union([
    z.object({
        ...recoverShape,
        kind: z.enum(["found"]),
        source: z.enum(["lastSession", "last24h", "older"]),
        part: FoundPartSchema,
    }),
    z.object({ ...recoverShape, kind: z.enum(["wrapup"]) }),
]);
export type Recover = z.infer<typeof RecoverSchema>;

/** A change the script made to an item on Bunpro; a state is null if not known. */
export interface Change {
    item: ReviewState["item"];
    reviewId: number;
    before: ReviewState | null;
    after: ReviewState | null;
}

/** An Anki card's numbers. */
const CardStatsSchema = z.object({
    cardId: z.number(),
    /** "new", "learning", "review" or "relearning". */
    type: z.string(),
    /** Anki's queue number; null if not read. */
    queue: z.nullable(z.number()),
    /** Days. */
    interval: z.number(),
    /** Permille. */
    ease: z.number(),
    reps: z.number(),
    lapses: z.number(),
    /**
     * When Anki next wants it (ms): the start of its due day, or a
     * (re)learning step's time. Null if new or not known.
     */
    due: z.nullable(z.number()),
    /** FSRS's memory state; null if not read or the card has none. */
    memory: z.nullable(
        z.object({ stability: z.number(), difficulty: z.number() }),
    ),
});
export type CardStats = z.infer<typeof CardStatsSchema>;

/**
 * One side of an event: `after` is absent if the event didn't change it, null
 * if it did but the result isn't known.
 */
export interface Side<T> {
    before: T | null;
    after?: T | null;
}

const sideOf = <T>(schema: z.ZodMiniType<T>) =>
    z.object({
        before: z.nullable(schema),
        after: z.optional(z.nullable(schema)),
    });

/** Bunpro's state of an item's review and Anki's of its card, around an event. */
export interface ItemStats {
    item: ReviewState["item"];
    reviewId: number;
    review: Side<ReviewState>;
    card: Side<CardStats>;
}

const ItemStatsSchema = z.object({
    item: z.object({ type: z.enum(REVIEWABLE_TYPES), id: z.number() }),
    reviewId: z.number(),
    review: sideOf(ReviewStateSchema),
    card: sideOf(CardStatsSchema),
});

const LogEntrySchema = z.object({
    id: z.number(),
    /** ms since epoch. */
    at: z.number(),
    kind: z.enum(["ok", "warn", "error"]),
    text: z.string(),
    recover: z.optional(RecoverSchema),
    /**
     * One for an item's entry, one per item for a deck's (none up to 1.0.x).
     */
    stats: z.optional(z.array(ItemStatsSchema)),
});
export type LogEntry = z.infer<typeof LogEntrySchema>;

/**
 * Script versions up to 1.0.1 kept the Log as one list in Tampermonkey's
 * storage under this key.
 */
const OLD_LOG_KEY = "notifications";
/** The id of the last entry seen in the Log tab. */
const LOG_READ_KEY = "notificationsReadTo";
/** Saved anew after each write to the Log, which tells every tab. */
const LOG_CHANGED_KEY = "logChanged";
const LOG_KEPT = 10_000;

const logReadTo = stored(LOG_READ_KEY, z.number(), 0);

/** The entries among `raw` that can be read. */
const readEntries = (raw: readonly unknown[]): LogEntry[] =>
    raw.flatMap((entry) => {
        const parsed = LogEntrySchema.safeParse(entry);
        return parsed.success ? [parsed.data] : [];
    });

/** The old list, which the new database takes over. */
function oldLog() {
    const list = GM_getValue<unknown>(OLD_LOG_KEY, null);
    const entries = readEntries(Array.isArray(list) ? list : []);
    return {
        entries,
        written: () => {
            const last = Math.max(0, ...entries.map((entry) => entry.id));
            // After a Clear the mark is above every entry: the next ones,
            // numbered from here, must count as unread.
            if (logReadTo.load() > last) logReadTo.save(last);
            GM_deleteValue(OLD_LOG_KEY);
        },
    };
}

const log = logDatabase(oldLog);

const logChanged = (): void => GM_setValue(LOG_CHANGED_KEY, Math.random());

let logFailureTold = false;

/** A write to the Log failed: told once a page load, and never to the caller. */
function logFailed(error: unknown): void {
    if (logFailureTold) return;
    logFailureTold = true;
    console.warn(
        `[bunpro-fsrs] Can't keep the Log in this browser's storage (IndexedDB): ${messageOf(error)}`,
    );
}

/** What an entry can carry besides its text. */
export interface LogExtra {
    /** Gives the entry a Recover button. */
    recover?: Recover | undefined;
    stats?: ItemStats[] | undefined;
}

/** Adds an entry without making the caller wait; entries keep the order of the calls. */
export function addNotification(
    kind: LogEntry["kind"],
    text: string,
    { recover, stats }: LogExtra = {},
): void {
    const entry = {
        at: Date.now(),
        kind,
        text,
        ...(recover ? { recover } : {}),
        ...(stats?.length ? { stats } : {}),
    };
    void log.add(entry, LOG_KEPT).then(logChanged, logFailed);
}

/** Only the text a search looks at: checking a whole entry takes far longer. */
const TextSchema = z.object({ text: z.string() });

/**
 * The newest `limit` entries whose text has every word of `query`, ignoring
 * case (a blank query: all), newest first, and whether there are more.
 */
export async function loadNotifications(
    query: string,
    limit: number,
): Promise<{ entries: LogEntry[]; more: boolean }> {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const matching = (raw: unknown): LogEntry | null => {
        const parsed = TextSchema.safeParse(raw);
        if (!parsed.success) return null;
        const text = parsed.data.text.toLowerCase();
        if (!words.every((word) => text.includes(word))) return null;
        return readEntries([raw])[0] ?? null;
    };
    // One more than asked for tells whether there are more.
    const found = await log.newest(limit + 1, matching);
    return { entries: found.slice(0, limit), more: found.length > limit };
}

/** Every entry, oldest first. */
export const loadAllNotifications = async (): Promise<LogEntry[]> =>
    readEntries(await log.all());

export const scriptVersion = (): string => GM_info.script.version;

export const clearNotifications = (): Promise<void> =>
    log.clear().then(logChanged, logFailed);

/** What the Recover button of the log entry `id` needs, if it still has one. */
export const loadRecover = (id: number): Promise<Recover | undefined> =>
    log.get(id).then(
        (entry) => readEntries([entry])[0]?.recover,
        (error: unknown) => {
            logFailed(error);
            return undefined;
        },
    );

/** Takes the Recover button off a log entry, in one transaction. */
export const removeRecover = (id: number): Promise<void> =>
    log
        .change(id, (raw) => {
            const [entry] = readEntries([raw]);
            if (!entry) return null;
            const { recover: _, ...rest } = entry;
            return rest;
        })
        .then(logChanged, logFailed);

/** How many errors and warnings haven't been seen yet; "ok" ones never count. */
export async function unreadCounts(): Promise<{
    errors: number;
    warnings: number;
}> {
    const [errors = 0, warnings = 0] = await log.countAbove(logReadTo.load(), [
        "error",
        "warn",
    ]);
    return { errors, warnings };
}

/** Marks the entries up to `id` as seen. */
export function markNotificationsRead(id: number): void {
    // Saved only when it moves: a save calls the listeners, which may call this.
    if (id > logReadTo.load()) logReadTo.save(id);
}

export const onNotificationsChanged = (onChange: () => void) =>
    onSaved([LOG_CHANGED_KEY, LOG_READ_KEY], onChange);

/** Where the status indicator was dropped: offsets from a window corner's edges. */
const IndicatorPositionSchema = z.object({
    corner: z.enum(["top-left", "top-right", "bottom-left", "bottom-right"]),
    x: z.number(),
    y: z.number(),
});
export type IndicatorPosition = z.infer<typeof IndicatorPositionSchema>;

const POSITION_KEY = "indicatorPosition";

/** null: the default place, which the stylesheet gives. */
export const indicatorPosition = stored<IndicatorPosition | null>(
    POSITION_KEY,
    z.nullable(IndicatorPositionSchema),
    null,
);

export const onIndicatorMoved = (onChange: () => void) =>
    onSaved([POSITION_KEY], onChange);
