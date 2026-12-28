/**
 * A fake Bunpro and AnkiConnect for the tests, reached through the fake
 * GM_xmlhttpRequest (./gm.ts), so the script's own request code runs.
 *
 * The state lives on globalThis: each test loads the script's modules afresh
 * (vi.resetModules), and the fakes must outlive that, as Tampermonkey's
 * storage and the two servers outlive a page load.
 *
 * IndexedDB (the queue's storage) is one in-memory factory per world, shared
 * by every module instance as the tabs of an origin share the real one.
 */
import { isDeepStrictEqual } from "node:util";

import { IDBFactory, IDBKeyRange } from "fake-indexeddb";

import type { ItemStats, Recover } from "@/storage";

export const H = 3600e3;
export const D = 86400e3;
/** Anki's day number today. */
export const DAY0 = 1000;
/** Bunpro's stage intervals in seconds (stage 0..12). */
const STAGE = [
    0,
    4 * 3600,
    8 * 3600,
    86400,
    2 * 86400,
    4 * 86400,
    8 * 86400,
    12 * 86400,
    24 * 86400,
    48 * 86400,
    96 * 86400,
    176 * 86400,
    730 * 86400,
];

interface Review {
    id: number;
    streak: number;
    /** next_review in ms, or null. */
    next: number | null;
    studied: number;
    /** Accuracy in whole percent (Bunpro truncates); null after a reset. */
    acc: number | null;
    /** updated_at in ms; absent → not sent (the settle guard doesn't apply). */
    updated?: number | undefined;
    /** started_studying_at in ms; absent → not sent. Reset and master set it. */
    started?: number | undefined;
    /** review_misses: wrong answers not yet closed by a passed wrap-up; absent → not sent. */
    misses?: number | undefined;
    /** Removed from reviews: the record stays, with complete false. */
    removed?: boolean | undefined;
    /** is_recurring_mastered (Master+); absent → not sent. set_streak keeps it. */
    recurringMastered?: boolean | undefined;
    /** is_fsrs: Bunpro schedules it with its own FSRS; always sent, false by default. */
    fsrs?: boolean | undefined;
}

interface Stub {
    note: number;
    reviewId: number;
    gp: number;
    /** Anki queue: 0 new, 1 intraday (re)learning, 2 review, -1 suspended, … */
    queue: number;
    /** Anki card type: 0 new, 1 learning, 2 review, 3 relearning, whatever the queue. */
    cardType: number;
    /** Day number, or epoch seconds for queue 1. */
    due: number;
    isDue: boolean;
    /** The BridgeState field's text, or undefined if the note type lacks it. */
    counts: string | undefined;
    /** Interval Anki gives on Good, in days. */
    goodIvl: number;
    /** Anki's repetitions, lapses and ease factor (permille) of the card. */
    reps: number;
    lapses: number;
    factor: number;
    /** FSRS's memory state as cards.get gives it; default: none. */
    memory?: { stability: number; difficulty: number };
    /** Its Name and ReviewableType fields. */
    name: string;
    type: string;
    /** Its deck's ID and note type's name. */
    deck: number;
    model: string;
}

/** A note that isn't a stub, e.g. a Basic card in the linked deck. */
interface OtherNote {
    note: number;
    deck: number;
    model: string;
}

/** The fields of the stub note type, as Anki lists them. */
export const STUB_TYPE_FIELDS = [
    "ReviewId",
    "ReviewableType",
    "ReviewableId",
    "Name",
    "Link",
    "BridgeState",
];

export type ValueListener = (
    key: string,
    oldValue: unknown,
    newValue: unknown,
    remote: boolean,
) => void;

export interface World {
    gm: Map<string, unknown>;
    /** Tampermonkey menu commands, by name. */
    menu: Map<string, () => void>;
    reviews: Map<number, Review>;
    stubs: Map<number, Stub>;
    /** Bunpro writes, e.g. "set 10 4". */
    bunpro: string[];
    /** Anki writes, e.g. "answer 100 3", "counts 101 6/0". */
    anki: string[];
    notices: {
        kind: string;
        text: string;
        recover?: Recover;
        stats?: ItemStats[];
    }[];
    /** Value-change listeners by id: the key and the callback. */
    gmListeners: Map<number, [string, ValueListener]>;
    gmListenerIds: number;
    refreshes: number;
    userId: number;
    /** The account's SRS interval modifiers, as /user gives them (absent: not sent). */
    modifiers: { grammar?: number; vocab?: number };
    /** Bunpro's Review Queueing Timing: daily floors day-long stages to 3 AM. */
    rounding: "daily" | "hourly";
    /** The account's time zone: Bunpro's 3 AM and full hours are in it, and /user gives it. */
    timeZone: string;
    /** Anki's "Next day starts at" hour. */
    rolloverHour: number;
    /** AnkiConnect not running. */
    ankiDown: boolean;
    /** A real (throwaway) AnkiConnect's URL to answer in the fake's place, or null. */
    realAnki: string | null;
    /** Review IDs whose set_streak, add or remove fails (HTTP 500). */
    failSet: Set<number>;
    /** Stages whose set_streak fails (HTTP 500), to fail one step of a raise-then-lower. */
    failStage: Set<number>;
    /** Card IDs whose answers Anki refuses. */
    refuse: Set<number>;
    /** Answers Anki takes before refusing the rest (all by default). */
    answersLeft: number;
    /** The next this many answerCards requests are done, but their replies are lost (a timeout). */
    lostReplies: number;
    /** The next this many answerCards requests fail "not at top of queue" (Anki's study queues). */
    queueMisses: number;
    /** Anki's review log: a row per answer taken, its ID the time (ms) Anki took it. */
    reviewLog: { cardId: number; id: number; ease: number }[];
    /** No review card tells Anki's day number: `prop:due=` finds none. */
    dayUnknown: boolean;
    /**
     * Anki also holds a review card of its own, not a stub, due this many days
     * from today (`prop:due=`); the day-number lookup may find today by it.
     */
    dayCardOffset: number;
    /** An AnkiConnect older than 26.12.25.0: getToday sends no dayNumber. */
    oldAnkiConnect: boolean;
    /** Runs once, on the next hydrate request (to act "meanwhile"). */
    onHydrate: (() => void) | null;
    /** The item IDs asked for in hydrate requests, in order. */
    hydrated: number[];
    /**
     * Runs once, just before the next AnkiConnect action or method of that
     * name: throwing fails it, returning a value replaces Anki's reply.
     */
    before: Partial<Record<Hookable, () => unknown>>;
    /** AnkiConnect requests to keep in flight (see holdAnki). */
    holds: { action: Hookable; arrived: () => void; released: Promise<void> }[];
    /** Anki's decks, name → ID. */
    decks: Record<string, number>;
    /** Anki's presets by ID. */
    presets: Map<number, Preset>;
    /** Deck name → its preset's ID; a deck not listed is filtered (no preset). */
    deckPresets: Record<string, number>;
    /** Replies for the next AnkiConnect requests, in order, instead of the fake's. */
    ankiReplies: AnkiReply[];
    /** Anki's note types, name → ID and field names. */
    noteTypes: Record<string, { id: number; fields: string[] }>;
    otherNotes: OtherNote[];
    /** AnkiConnect's answer to requestPermission. */
    permission: "granted" | "denied";
    requireApikey: boolean;
    /** The collection's scheduler setting. */
    fsrs: boolean;
    /** Bunpro's /user reply as given, instead of the account's. */
    userReply: unknown;
    /** Bunpro's Master+ switches. */
    masterPlus: { grammar: boolean; vocab: boolean };
    /** Bunpro's /user/advanced_settings reply as given, instead of masterPlus's. */
    settingsReply: unknown;
    /** Bunpro paths that fail, with their HTTP status, e.g. "/user" → 500. */
    failPaths: Map<string, number>;
    /** Raw records added to every hydrate reply; `hydrateReply` replaces it. */
    hydrateExtra: unknown[];
    hydrateReply: unknown;
    /** The reply to a change on Bunpro as given, instead of the changed review. */
    changeReply: unknown;
    /** Answers given elsewhere, as Bunpro's history lists them (see answeredElsewhere). */
    history: HistoryRecord[];
    /** How many times either history route was asked. */
    historyFetches: number;
    /** The history routes' reply as given, instead of the history. */
    historyReply: unknown;
    /** The queries of Anki's findCards requests, in order. */
    searches: string[];
    /** How many times the review queue was asked (a 304 counts). */
    queueReads: number;
    /** Entries in the review queue besides the reviews': items that have no review here. */
    queueExtra: { type: string; id: number; next: number }[];
    /** The review queue's reply as given, instead of the reviews'. */
    queueReply: unknown;
    /** Bunpro's items, by type and slug (/reviewables/...). */
    items: BunproItem[];
    /** Bunpro's decks, by deck code. */
    bunproDecks: Record<string, BunproDeck>;
}

interface HistoryRecord {
    reviewId: number;
    /** The hour Bunpro files it under, ms. */
    hour: number;
    correct: boolean;
    /** What Bunpro calls the entry; a self-study answer has its own id sequence. */
    type: string;
    /** Order of giving it. */
    seq: number;
    /** Bunpro's session it was given in; later sessions have higher numbers. */
    session: number;
}

/** fsrs-rs FSRS6_DEFAULT_PARAMETERS: a preset's FSRS-6 parameters. */
export const FSRS6_DEFAULTS = [
    0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722,
    0.1666, 0.796, 1.4835, 0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425,
    0.0912, 0.0658, 0.1542,
];

/** A preset, as AnkiConnect's getDeckConfig gives it (the parts read here). */
interface Preset {
    id: number;
    name: string;
    new: { delays: number[]; perDay: number };
    rev: { perDay: number };
    lapse: { delays: number[] };
    desiredRetention?: number;
    fsrsParams6?: number[];
    sm2Retention?: number;
}

/**
 * A raw AnkiConnect reply; `throws`: Tampermonkey won't even send the
 * request; `timeout`: no reply in time.
 */
type AnkiReply =
    { status?: number; body?: unknown } | { throws: Error } | { timeout: true };

export interface BunproItem {
    type: string;
    id: number;
    title: string;
    slug: string;
}

interface BunproDeck {
    title: string;
    units: { id: number | string; items: BunproItem[] }[];
    /** Bunpro's count of the deck's items, if not the units' total. */
    total?: number;
    /** Items listed without their details (Bunpro's `included`). */
    undetailed?: number[];
    /** Contents replies leave out the page count. */
    unpaged?: boolean;
}

/** The AnkiConnect actions and methods `before` can hook. */
const HOOKABLE = [
    "findCards",
    "cardsInfo",
    "getDeckConfig",
    "createDeck",
    "deleteDecks",
    "cloneDeckConfigId",
    "setDeckConfigId",
    "removeDeckConfigId",
    "saveDeckConfig",
    "createModel",
    "deckNamesAndIds",
    "deckNameFromId",
    "deleteNotes",
    "setDueDate",
    "setSpecificValueOfCard",
    "answerCards",
    "getReviewsOfCards",
    "updateNoteFields",
    "addNote",
    "findNotes",
    "notesInfo",
    "modelNamesAndIds",
    "modelFieldNames",
    "cards.get",
    "statistics.getToday",
] as const;
type Hookable = (typeof HOOKABLE)[number];

declare global {
    var __world: World;
}

export function resetWorld(): World {
    Object.defineProperty(globalThis, "indexedDB", {
        value: new IDBFactory(),
        configurable: true,
        writable: true,
    });
    // The factory's own: Node has none, and it takes no other.
    Object.defineProperty(globalThis, "IDBKeyRange", {
        value: IDBKeyRange,
        configurable: true,
        writable: true,
    });
    globalThis.__world = {
        gm: new Map(),
        menu: new Map(),
        reviews: new Map(),
        stubs: new Map(),
        bunpro: [],
        anki: [],
        notices: [],
        gmListeners: new Map(),
        gmListenerIds: 1,
        refreshes: 0,
        userId: 1,
        modifiers: { grammar: 1, vocab: 1 },
        rounding: "daily",
        timeZone: new Intl.DateTimeFormat().resolvedOptions().timeZone,
        rolloverHour: 4,
        ankiDown: false,
        realAnki: null,
        failSet: new Set(),
        failStage: new Set(),
        refuse: new Set(),
        answersLeft: Infinity,
        lostReplies: 0,
        queueMisses: 0,
        reviewLog: [],
        dayUnknown: false,
        dayCardOffset: 0,
        oldAnkiConnect: false,
        onHydrate: null,
        hydrated: [],
        before: {},
        holds: [],
        decks: { Default: 9, Bunpro: 1 },
        presets: new Map([
            [
                1,
                {
                    id: 1,
                    name: "Default",
                    new: { delays: [1, 10], perDay: 20 },
                    rev: { perDay: 200 },
                    lapse: { delays: [10] },
                    desiredRetention: 0.9,
                    fsrsParams6: [],
                    sm2Retention: 0.9,
                },
            ],
        ]),
        deckPresets: { Default: 1, Bunpro: 1 },
        ankiReplies: [],
        noteTypes: {
            Basic: { id: 3, fields: ["Front", "Back"] },
            "Bunpro stub": { id: 2, fields: STUB_TYPE_FIELDS },
        },
        otherNotes: [],
        permission: "granted",
        requireApikey: false,
        fsrs: true,
        masterPlus: { grammar: false, vocab: false },
        settingsReply: undefined,
        userReply: undefined,
        failPaths: new Map(),
        hydrateExtra: [],
        hydrateReply: undefined,
        changeReply: undefined,
        history: [],
        historyFetches: 0,
        historyReply: undefined,
        searches: [],
        queueReads: 0,
        queueExtra: [],
        queueReply: undefined,
        items: [],
        bunproDecks: {},
    };
    return globalThis.__world;
}

export const world = () => globalThis.__world;

/** The review queue was read just now by some tab: a check doesn't read it again. */
export const queueJustRead = () => world().gm.set("queueLastRead", Date.now());

/**
 * Bunpro counts a correct answer given in this browser before its page reports
 * it (a miss only with its wrap-up), and passing the wrap-up clears the misses
 * it held.
 */
export function countedByBunpro(reviewId: number): void {
    for (const r of world().reviews.values())
        if (r.id === reviewId) {
            r.studied++;
            if (r.misses !== undefined) r.misses = 0;
        }
}

/** Bunpro holds a miss given in this browser (review_misses) before its page reports it. */
export function missedOnBunpro(reviewId: number): void {
    for (const r of world().reviews.values())
        if (r.id === reviewId) r.misses = (r.misses ?? 0) + 1;
}

/**
 * An answer given elsewhere to the review of `gp`, `hoursAgo` hours before
 * now (a miss is one entry with its wrap-up, as Bunpro lists it). `session`
 * is Bunpro's session of it; by default each hour is a session of its own.
 */
export function answeredElsewhere(
    gp: number,
    hoursAgo: number,
    correct: boolean,
    session?: number,
): void {
    const w = world();
    const hour = Math.floor(Date.now() / H) * H - hoursAgo * H;
    w.history.push({
        reviewId: gp * 10,
        hour,
        correct,
        type: "review",
        seq: w.history.length,
        session: session ?? hour,
    });
}

/**
 * The item reset on Bunpro at `at` (ms), as seen live 2026-12-16: the same
 * review, counts and accuracy cleared, `started_studying_at` set, and its
 * entries gone from the history.
 */
export function resetOnBunpro(gp: number, at: number): void {
    const w = world();
    Object.assign(review(gp), {
        streak: 0,
        studied: 0,
        acc: null,
        started: at,
    });
    w.history = w.history.filter((r) => r.reviewId !== gp * 10);
}

/** A self-study sentence answer in the history, under its own `id`. */
export function selfStudyAnswer(
    id: number,
    hoursAgo: number,
    correct: boolean,
): void {
    const w = world();
    const hour = Math.floor(Date.now() / H) * H - hoursAgo * H;
    w.history.push({
        reviewId: id,
        hour,
        correct,
        type: "self_study_review",
        seq: w.history.length,
        session: hour,
    });
}

/** Bunpro's order: hour descending; in an hour the misses, then the correct ones, newest first. */
const historyOrder = (a: HistoryRecord, b: HistoryRecord) =>
    b.hour - a.hour || Number(a.correct) - Number(b.correct) || b.seq - a.seq;

/** `/summary/last_24_hours` and `/summary/last_session`. */
function bunproHistory(route: string): [number, unknown] {
    const w = world();
    w.historyFetches++;
    if (w.historyReply !== undefined) return [200, w.historyReply];
    const recent = (r: HistoryRecord) => Date.now() - r.hour < 24 * H;
    const newest = Math.max(...w.history.map((r) => r.session));
    const shown = w.history.filter((r) =>
        route === "last_24_hours" ? recent(r) : r.session === newest,
    );
    // As Bunpro lists them: ids as strings, each session once.
    const sessions = [...new Set(shown.map((r) => r.session))].map((id) => ({
        id: String(id),
    }));
    const stamp = (hour: number) =>
        `${new Date(hour).toISOString().slice(0, 13).replace("T", " ")}:00:00 +0000`;
    return [
        200,
        {
            history_objects: shown.sort(historyOrder).map((r) => ({
                id: r.reviewId,
                type: r.type,
                status: r.correct,
                time: stamp(r.hour),
                study_question: {},
                reviewable: {},
            })),
            review_sessions: { data: sessions },
            next_review: null,
        },
    ];
}

/**
 * Keeps the next AnkiConnect request that does `action` (in a `multi` too) in
 * flight until `release`: Anki neither does it nor replies before. `asked`
 * resolves once the script has sent it.
 */
export function holdAnki(action: Hookable) {
    let arrived = () => {};
    let release = () => {};
    const asked = new Promise<void>((resolve) => (arrived = resolve));
    const released = new Promise<void>((resolve) => (release = resolve));
    world().holds.push({ action, arrived, released });
    return { asked, release };
}

/** The hold on this request, if any; taken, so it holds one request only. */
export function takeHold(raw: unknown): Promise<void> | null {
    const body = raw as AnkiBody;
    const actions =
        body.action === "multi"
            ? body.params.actions.map((a) => a.action)
            : [body.action];
    const { holds } = world();
    const at = holds.findIndex((h) => actions.includes(h.action));
    const [hold] = at < 0 ? [] : holds.splice(at, 1);
    if (!hold) return null;
    hold.arrived();
    return hold.released;
}

/** Runs `act` just before the `n`th hydrate request from now (1: the next). */
export function atHydrate(n: number, act: () => void): void {
    let left = n;
    const hook = () => {
        if (--left === 0) act();
        else world().onHydrate = hook;
    };
    world().onHydrate = hook;
}

/** Runs `hook` on the first card read after the next answer Anki is sent. */
export function atReadAfterAnswer(hook: () => unknown): void {
    world().before.answerCards = () => {
        world().before["cards.get"] = hook;
    };
}

/** Counts as the script stores them; "s/m" or "s/m at" for short. */
export function countsJson(short: string): string {
    const m = /^(\d+)\/(\d+)(?: (\d+))?$/.exec(short);
    if (!m) throw new Error(`bad counts ${short}`);
    return JSON.stringify({
        v: 1,
        times_studied: Number(m[1]),
        misses: Number(m[2]),
        ...(m[3] ? { forwarded_at: new Date(Number(m[3])).toISOString() } : {}),
    });
}

export interface ItemSpec {
    gp: number;
    streak?: number;
    next: number | null;
    studied?: number;
    acc?: number;
    updated?: number;
    started?: number;
    /** review_misses; default: not sent. */
    misses?: number;
    /** Removed from the Bunpro reviews: stage 0, no next review. */
    removed?: boolean;
    /** Flagged for Master+. */
    recurringMastered?: boolean;
    /** Scheduled by Bunpro's own FSRS. */
    fsrs?: boolean;
    queue?: number;
    /** Default: new for queue 0, relearning for queue 1, else review. */
    cardType?: number;
    due?: number;
    isDue?: boolean;
    /** Short counts ("10/1"); default: Bunpro's own. null: empty field. */
    counts?: string | null;
    /** The field's text as given. */
    rawCounts?: string;
    goodIvl?: number;
    deck?: number;
    model?: string;
    /** A new card (queue 0) never scheduled, so with no review-log row. */
    unscheduled?: boolean;
}

/** Items: review ID gp·10, card gp·100, note gp·100+1. */
export function setup(items: ItemSpec[]): void {
    const w = world();
    w.reviews.clear();
    w.stubs.clear();
    w.bunpro.length = 0;
    w.anki.length = 0;
    for (const x of items) {
        const studied = x.studied ?? 10;
        const acc = x.acc ?? 90;
        w.reviews.set(x.gp, {
            id: x.gp * 10,
            streak: x.streak ?? 5,
            next: x.next,
            studied,
            acc,
            updated: x.updated,
            started: x.started,
            misses: x.misses,
            removed: x.removed,
            recurringMastered: x.recurringMastered,
            fsrs: x.fsrs,
        });
        const own = `${studied}/${Math.floor(studied * (1 - acc / 100) + 1e-9)}`;
        w.stubs.set(x.gp * 100, {
            note: x.gp * 100 + 1,
            reviewId: x.gp * 10,
            gp: x.gp,
            queue: x.queue ?? 2,
            cardType: x.cardType ?? { 0: 0, 1: 3 }[x.queue ?? 2] ?? 2,
            due: x.due ?? DAY0,
            isDue: x.isDue ?? false,
            counts:
                x.rawCounts ??
                (x.counts === null ? "" : countsJson(x.counts ?? own)),
            goodIvl: x.goodIvl ?? 10,
            reps: 10,
            lapses: 1,
            factor: 2500,
            name: `gp${x.gp}`,
            type: "GrammarPoint",
            deck: x.deck ?? 1,
            model: x.model ?? "Bunpro stub",
        });
        // A card reset in Anki has history; setDueDate logged a row at creation.
        if (stub(x.gp).cardType === 0 && !x.unscheduled)
            w.reviewLog.push({ cardId: x.gp * 100, id: 1, ease: 0 });
    }
}

function found<T>(x: T | undefined, what: string): T {
    if (x === undefined) throw new Error(`no ${what}`);
    return x;
}
export const review = (gp: number) =>
    found(world().reviews.get(gp), `review gp${gp}`);
export const stub = (gp: number) =>
    found(world().stubs.get(gp * 100), `stub gp${gp}`);
/** The review's next_review; throws if it has none. */
export const nextOf = (gp: number) =>
    found(review(gp).next ?? undefined, `next review for gp${gp}`);

const pad = (n: number) => String(n).padStart(2, "0");
const localDate = (t: number) => {
    const d = new Date(t);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

/** When Anki's next day starts: the next rollover (4 AM by default). */
function nextDayAt(): number {
    // Test tables ask for day starts before any world exists.
    const rolloverHour = "__world" in globalThis ? world().rolloverHour : 4;
    const at = new Date();
    if (at.getHours() >= rolloverHour) at.setDate(at.getDate() + 1);
    at.setHours(rolloverHour, 0, 0, 0);
    return at.getTime();
}
const ankiToday = () => localDate(nextDayAt() - D);
/** When Anki's day `dayNumber` starts. */
export const dayStart = (dayNumber: number) =>
    nextDayAt() + (dayNumber - DAY0 - 1) * D;

/** One per zone: a new formatter for every step back to 3 AM is too slow. */
const clocks = new Map<string, Intl.DateTimeFormat>();

/** The date and time a clock in the account's time zone reads at `at`. */
function accountClock(at: number) {
    const { timeZone } = world();
    let clock = clocks.get(timeZone);
    if (!clock) {
        clock = new Intl.DateTimeFormat("sv-SE", {
            timeZone,
            dateStyle: "short",
            timeStyle: "medium",
        });
        clocks.set(timeZone, clock);
    }
    const parts = clock.format(at).split(" ");
    const [date = "", time = ""] = parts;
    const [hour = 0, minute = 0, second = 0] = time.split(":").map(Number);
    return { date: Date.parse(date), hour, minute, second };
}

/** The day `at` belongs to for Bunpro: it starts at 3 AM. */
function bunproDay(at: number): number {
    const { date, hour } = accountClock(at);
    return hour < 3 ? date - D : date;
}

/**
 * Bunpro: the stage's interval times the (grammar) modifier; short stages, and
 * all with hourly timing, round down to the hour, longer ones to 3 AM.
 */
export function bunproNext(now: number, stage: number): number {
    const base = STAGE[stage];
    if (base === undefined) throw new Error(`no stage ${stage}`);
    const seconds = base * (world().modifiers.grammar ?? 1);
    const at = now + seconds * 1000;
    if (seconds < 86400 || world().rounding === "hourly") {
        const { minute, second } = accountClock(at);
        return at - (minute * 60 + second) * 1000 - (at % 1000);
    }
    // Back to where the day starts, a quarter hour (as zone offsets go) a step.
    const quarter = H / 4;
    let start = at - (at % quarter);
    while (bunproDay(start - quarter) === bunproDay(at)) start -= quarter;
    return start;
}

// ---- Bunpro -------------------------------------------------------------

/** The one element the script sends (it never batches these). */
function only<T>(list: T[]): T {
    const [x] = list;
    if (x === undefined || list.length > 1)
        throw new Error(`expected one, got ${list.length}`);
    return x;
}

/** The request bodies the script sends, as far as the fakes read them. */
interface BunproBody {
    reviewables: [string, number][];
    page: number;
    per_page: number;
    deck_unit_id: string;
    action_type: string;
    review_ids: number[];
    new_streak: number;
    deck_id: number | null;
}
interface AnkiParams {
    query: string;
    deck: string;
    decks: string[];
    configId: number;
    cloneFrom: number;
    name: string;
    config: Preset;
    inOrderFields: string[];
    cardTemplates: unknown[];
    cardsToo: boolean;
    warning_check: boolean;
    days: string;
    card: number;
    keys: string[];
    newValues: number[];
    modelName: string;
    notes: number[];
    cards: number[];
    answers: { cardId: number; ease: number }[];
    /** updateNoteFields' note; addNote's has no id and all the fields. */
    note: {
        id: number;
        fields: {
            BridgeState?: string;
            ReviewId?: string;
            ReviewableId?: string;
            Name?: string;
        };
    };
    actions: { action: string; params: AnkiParams }[];
    id: string;
}
interface AnkiBody {
    action: string;
    method: string;
    params: AnkiParams;
}
interface StoredCounts {
    times_studied: number;
    misses: number;
    forwarded_at?: string;
}

/** How many entries Bunpro's review queue has at most. */
const QUEUE_SIZE = 500;

/**
 * Bunpro's review queue: the reviews with a next date and the extra entries,
 * soonest first, cut at QUEUE_SIZE, with a weak ETag of its content. A request
 * with that ETag gets 304 and no body.
 */
function bunproQueue(
    sent: Record<string, string>,
): [number, unknown, Record<string, string>] {
    const w = world();
    w.queueReads++;
    const entries =
        w.queueReply ??
        [
            ...[...w.reviews].flatMap(([gp, r]) =>
                r.next === null
                    ? []
                    : [{ type: "GrammarPoint", id: gp, next: r.next }],
            ),
            ...w.queueExtra,
        ]
            .sort((a, b) => a.next - b.next)
            .slice(0, QUEUE_SIZE)
            .map(({ type, id, next }) => ({
                reviewable: {
                    data: {
                        id: String(id),
                        type: type === "Vocab" ? "vocab" : "grammar_point",
                        attributes: { id, type_pascal: type },
                    },
                },
                next_review: new Date(next).toISOString(),
            }));
    let hash = 5381;
    for (const c of JSON.stringify(entries))
        hash = (hash * 33 + c.charCodeAt(0)) % 2 ** 32;
    const etag = `W/"${hash.toString(16)}"`;
    const headers = {
        etag,
        "cache-control": "max-age=0, private, must-revalidate",
    };
    return sent["If-None-Match"] === etag
        ? [304, null, headers]
        : [200, entries, headers];
}

export function bunpro(
    method: string,
    path: string,
    raw: unknown,
    headers: Record<string, string> = {},
): [number, unknown, Record<string, string>?] {
    const w = world();
    const body = raw as BunproBody;
    // The methods the real API takes; any other is a script bug.
    const expected = {
        "/user": "GET",
        "/user/advanced_settings": "GET",
        "/reviews/hydrate_reviewables": "POST",
        "/reviews/update_via_action_type": "PATCH",
        "/summary/last_24_hours": "GET",
        "/summary/last_session": "GET",
        "/user_stats/review_queue": "GET",
    }[path];
    if (expected && method !== expected) return [405, null];
    const failure = w.failPaths.get(path.split("?")[0] ?? path);
    if (failure !== undefined) return [failure, null];
    if (path === "/user_stats/review_queue") return bunproQueue(headers);
    const summary = /^\/summary\/(last_24_hours|last_session)$/.exec(path);
    if (summary) return bunproHistory(summary[1] ?? "");
    const item =
        /^\/reviewables\/(grammar_point|vocab)\/([^?]+)\?locale=en$/.exec(path);
    if (item) {
        if (method !== "GET") return [405, null];
        const type = item[1] === "vocab" ? "Vocab" : "GrammarPoint";
        const slug = decodeURIComponent(item[2] ?? "");
        const found = w.items.find((i) => i.type === type && i.slug === slug);
        if (!found) return [404, null];
        return [
            200,
            {
                data: {
                    id: String(found.id),
                    attributes: { title: found.title, slug: found.slug },
                },
            },
        ];
    }
    const deck = /^\/decks\/([^/]+)(\/contents(\/matches)?)?$/.exec(path);
    if (deck) return bunproDeck(method, deck, body);
    if (path === "/user/advanced_settings" && w.settingsReply !== undefined)
        return [200, w.settingsReply];
    if (path === "/user/advanced_settings")
        return [
            200,
            {
                data: {
                    attributes: {
                        allow_recurring_mastered_grammar: w.masterPlus.grammar,
                        allow_recurring_mastered_vocab: w.masterPlus.vocab,
                    },
                },
            },
        ];
    if (path === "/user" && w.userReply !== undefined)
        return [200, w.userReply];
    if (path === "/user")
        return [
            200,
            {
                user: {
                    data: {
                        attributes: {
                            id: w.userId,
                            username: `user${w.userId}`,
                            srs_interval_modifier_grammar: w.modifiers.grammar,
                            srs_interval_modifier_vocab: w.modifiers.vocab,
                            time_zone_iana: w.timeZone,
                        },
                    },
                },
            },
        ];
    if (path === "/reviews/hydrate_reviewables") {
        const hook = w.onHydrate;
        w.onHydrate = null;
        hook?.();
        w.hydrated.push(...body.reviewables.map(([, id]) => id));
        const data = body.reviewables.flatMap(([t, id]) => {
            const r = w.reviews.get(id);
            return r ? [reviewRecord(t, id, r)] : [];
        });
        if (w.hydrateReply !== undefined) return [200, w.hydrateReply];
        return [200, { data: [...data, ...w.hydrateExtra] }];
    }
    if (
        path === "/reviews/update_via_action_type" &&
        body.action_type === "set_streak"
    ) {
        const id = only(body.review_ids);
        // What Bunpro does with a stage it doesn't have isn't known: the script
        // mustn't send one.
        if (STAGE[body.new_streak] === undefined) return [422, null];
        if (w.failSet.has(id) || w.failStage.has(body.new_streak))
            return [500, null];
        const data: unknown[] = [];
        for (const [gp, r] of w.reviews) {
            if (r.id !== id) continue;
            const raise = body.new_streak > r.streak;
            r.streak = body.new_streak;
            r.next = raise
                ? bunproNext(Date.now(), r.streak)
                : Date.now() - 1000;
            if (r.updated) r.updated = Date.now();
            w.bunpro.push(`set ${id} ${r.streak}`);
            data.push(reviewRecord("GrammarPoint", gp, r));
        }
        return [200, w.changeReply ?? { data }];
    }
    if (
        path === "/reviews/update_via_action_type" &&
        body.action_type === "remove"
    ) {
        const id = only(body.review_ids);
        const [, gp] = only(body.reviewables);
        if (body.deck_id !== null) return [422, null];
        const r = w.reviews.get(gp);
        if (!r || r.id !== id || r.removed) return [404, null];
        if (w.failSet.has(id)) return [500, null];
        // The same review (same ID), at stage 0, with no next review.
        Object.assign(r, {
            streak: 0,
            next: null,
            removed: true,
            started: Date.now(),
        });
        w.bunpro.push(`remove ${id}`);
        return [
            200,
            w.changeReply ?? { data: [reviewRecord("GrammarPoint", gp, r)] },
        ];
    }
    if (
        path === "/reviews/update_via_action_type" &&
        body.action_type === "add"
    ) {
        // Adding takes no review IDs, only the item.
        if (Object.hasOwn(body, "review_ids")) return [422, null];
        const [, gp] = only(body.reviewables);
        if (body.deck_id !== null) return [422, null];
        const r = w.reviews.get(gp);
        if (!r || !r.removed) return [404, null];
        if (w.failSet.has(r.id)) return [500, null];
        // The same review (same ID), at stage 0 and due at once.
        Object.assign(r, {
            streak: 0,
            next: Date.now(),
            removed: false,
            started: Date.now(),
        });
        w.bunpro.push(`add ${r.id}`);
        return [
            200,
            w.changeReply ?? { data: [reviewRecord("GrammarPoint", gp, r)] },
        ];
    }
    return [404, null];
}

/** A review as hydrate and the replies to changes send it. */
function reviewRecord(type: string, gp: number, r: Review) {
    const iso = (ms: number) => new Date(ms).toISOString();
    return {
        id: String(r.id),
        type: "review",
        attributes: {
            reviewable_type: type,
            reviewable_id: gp,
            streak: r.streak,
            next_review: r.next === null ? null : iso(r.next),
            times_studied: r.studied,
            accuracy: r.acc,
            complete: !r.removed,
            is_fsrs: r.fsrs ?? false,
            ...(r.recurringMastered ? { is_recurring_mastered: true } : {}),
            ...(r.updated ? { updated_at: iso(r.updated) } : {}),
            ...(r.started ? { started_studying_at: iso(r.started) } : {}),
            ...(r.misses === undefined ? {} : { review_misses: r.misses }),
        },
        relationships: {},
    };
}

/** A deck's info, unit counts, or one page of a unit's contents. */
function bunproDeck(
    method: string,
    [, code = "", contents, matches]: RegExpExecArray,
    body: BunproBody,
): [number, unknown] {
    const deck = world().bunproDecks[decodeURIComponent(code)];
    if (!deck) return [404, null];
    if (!contents) {
        if (method !== "GET") return [405, null];
        return [
            200,
            {
                deck: {
                    data: {
                        attributes: { deck_code: code, title: deck.title },
                    },
                },
            },
        ];
    }
    if (method !== "POST") return [405, null];
    if (matches) {
        const counts = deck.units.map((u) => ({
            deck_unit_id: u.id,
            count: u.items.length,
        }));
        const total = counts.reduce((n, u) => n + u.count, 0);
        return [200, { total: deck.total ?? total, unit_counts: counts }];
    }
    const unit = deck.units.find((u) => String(u.id) === body.deck_unit_id);
    if (!unit) return [404, null];
    const start = (body.page - 1) * body.per_page;
    const page = unit.items.slice(start, start + body.per_page);
    return [
        200,
        {
            contents: {
                data: page.map((i) => ({
                    attributes: {
                        contentable_type: i.type,
                        contentable_id: i.id,
                    },
                })),
                included: page
                    .filter((i) => !deck.undetailed?.includes(i.id))
                    .map((i) => ({
                        id: String(i.id),
                        attributes: {
                            slug: i.slug,
                            title: i.title,
                            type_pascal: i.type,
                        },
                    })),
            },
            ...(deck.unpaged
                ? {}
                : {
                      pagy: {
                          pages: Math.ceil(unit.items.length / body.per_page),
                      },
                  }),
        },
    ];
}

// ---- AnkiConnect ----------------------------------------------------------

/** The key of `names` that is `name`: Anki compares names ignoring case. */
function sameName(names: string[], name: string): string | undefined {
    return names.find((n) => n.toLowerCase() === name.toLowerCase());
}

/** Anki's own review card, which only tells the day-number lookup what today is. */
const DAY_CARD = 999_999;

function stubOf(cardId: number): Stub {
    const s = world().stubs.get(cardId);
    if (!s) throw new Error(`no card ${cardId}`);
    return s;
}

function fields(s: Stub) {
    return {
        ReviewId: { value: String(s.reviewId), order: 0 },
        ReviewableType: { value: s.type, order: 1 },
        ReviewableId: { value: String(s.gp), order: 2 },
        Name: { value: s.name, order: 3 },
        Link: { value: "", order: 4 },
        // Note types from before 0.2.0 lack it.
        ...(s.counts === undefined
            ? {}
            : { BridgeState: { value: s.counts, order: 5 } }),
    };
}

/** Runs the hook for `name`, if any; its reply, if it gives one. */
function runBefore(name: string): unknown {
    const w = world();
    const key = HOOKABLE.find((k) => k === name);
    if (!key) return undefined;
    const { [key]: hook, ...rest } = w.before;
    w.before = rest;
    return hook?.();
}

function v6(action: string, p: AnkiParams): unknown {
    const w = world();
    const replaced = runBefore(action);
    if (replaced !== undefined) return replaced;
    const all = [...w.stubs];
    // Anki's is:due matches queues 1 to 4 only, never suspended or buried cards.
    const dueNow = ([, s]: [number, Stub]) => s.isDue && s.queue >= 0;
    switch (action) {
        case "findCards": {
            const q = p.query;
            w.searches.push(q);
            const dayProbe = /prop:due=(-?\d+)/.exec(q);
            if (dayProbe)
                // Review cards due that many days from today (DAY0).
                return w.dayUnknown
                    ? []
                    : [
                          ...[...w.stubs]
                              .filter(
                                  ([, s]) =>
                                      s.queue === 2 &&
                                      s.due === DAY0 + Number(dayProbe[1]),
                              )
                              .map(([c]) => c),
                          ...(Number(dayProbe[1]) === w.dayCardOffset
                              ? [DAY_CARD]
                              : []),
                      ];
            const did = /^did:(\d+)$/.exec(q);
            if (did)
                return [...w.stubs]
                    .filter(([, s]) => s.deck === Number(did[1]))
                    .map(([c]) => c);
            const nids = /nid:([\d,]+)/.exec(q)?.[1]?.split(",");
            if (nids)
                return [...w.stubs]
                    .filter(([, s]) => nids.includes(String(s.note)))
                    .map(([c]) => c);
            // Stubs of items not due in Anki nor in a (re)learning step, by
            // type and ID (idleReviewIds).
            const idle = /^mid:\d+ -is:due -is:learn \((.+)\)$/.exec(q);
            if (idle) {
                const wanted = [
                    ...(idle[1] ?? "").matchAll(
                        /\("ReviewableType:(\w+)" "ReviewableId:(\d+)"\)/g,
                    ),
                ].map((m) => `${m[1]}:${m[2]}`);
                return all
                    .filter(
                        ([, s]) =>
                            !dueNow([0, s]) &&
                            ![1, 3].includes(s.cardType) &&
                            wanted.includes(`${s.type}:${s.gp}`),
                    )
                    .map(([c]) => c);
            }
            const gp = /ReviewableId:(\d+)/.exec(q);
            if (gp)
                return [...w.stubs]
                    .filter(([, s]) => s.gp === Number(gp[1]))
                    .map(([c]) => c);
            // One or several (`"ReviewId:1" OR "ReviewId:2"`).
            const rids = [...q.matchAll(/ReviewId:(\d+)/g)].map((m) =>
                Number(m[1]),
            );
            if (rids.length > 0)
                return [...w.stubs]
                    .filter(([, s]) => rids.includes(s.reviewId))
                    .map(([c]) => c);
            if (q.includes("(is:due OR is:new)"))
                return all
                    .filter((c) => dueNow(c) || c[1].cardType === 0)
                    .map(([c]) => c);
            if (q.includes("is:due")) return all.filter(dueNow).map(([c]) => c);
            if (q.includes("is:new"))
                return all.filter(([, s]) => s.cardType === 0).map(([c]) => c);
            // Every card of the note type (the full check).
            if (/^mid:\d+$/.test(q)) return all.map(([c]) => c);
            throw new Error(`unexpected findCards ${q}`);
        }
        case "cardsInfo":
            return p.cards.map((c) => {
                const s = w.stubs.get(c);
                // Unknown cards come back as empty objects.
                if (!s) return {};
                return {
                    cardId: c,
                    note: s.note,
                    queue: s.queue,
                    due: s.due,
                    interval: s.queue === 0 ? 0 : s.goodIvl,
                    factor: s.factor,
                    reps: s.reps,
                    lapses: s.lapses,
                    type: s.cardType,
                    fields: fields(s),
                };
            });
        case "answerCards": {
            if (w.queueMisses > 0) {
                w.queueMisses--;
                throw new Error("not at top of queue");
            }
            const { cardId, ease } = only(p.answers);
            const s = w.stubs.get(cardId);
            if (!s || w.refuse.has(cardId) || s.queue < 0 || w.answersLeft <= 0)
                return [false];
            w.answersLeft--;
            s.reps++;
            // Unique, as in Anki's revlog.
            w.reviewLog.push({
                cardId,
                id: Math.max(Date.now(), (w.reviewLog.at(-1)?.id ?? 0) + 1),
                ease,
            });
            w.anki.push(`answer ${cardId} ${ease}`);
            if (ease === 3) {
                s.queue = 2;
                s.cardType = 2;
                s.due = DAY0 + s.goodIvl;
                s.isDue = false;
            } else {
                s.queue = 1;
                s.cardType = 3;
                s.lapses++;
                s.due = Math.floor(Date.now() / 1000) + 600;
                s.isDue = true;
            }
            if (w.lostReplies > 0) {
                w.lostReplies--;
                throw new LostReply();
            }
            return [true];
        }
        case "getReviewsOfCards":
            // Keyed by card ID; a card without reviews, or unknown, has none.
            return Object.fromEntries(
                p.cards.map((cardId) => [
                    String(cardId),
                    w.reviewLog.filter((r) => r.cardId === cardId),
                ]),
            );
        case "updateNoteFields": {
            const s = [...w.stubs.values()].find((x) => x.note === p.note.id);
            if (!s) throw new Error(`Note was not found: ${p.note.id}`);
            const f = p.note.fields;
            // A field the note type lacks is ignored, as in Anki.
            if (f.BridgeState !== undefined && s.counts !== undefined) {
                s.counts = f.BridgeState;
                const j = JSON.parse(s.counts) as StoredCounts;
                w.anki.push(
                    `counts ${s.note} ${j.times_studied}/${j.misses}${j.forwarded_at ? ` ${Date.parse(j.forwarded_at)}` : ""}`,
                );
            }
            if (f.ReviewId) s.reviewId = Number(f.ReviewId);
            return null;
        }
        case "requestPermission":
            return {
                permission: w.permission,
                requireApikey: w.requireApikey,
                version: 6,
            };
        case "deckNamesAndIds":
            return w.decks;
        case "modelNamesAndIds":
            return Object.fromEntries(
                Object.entries(w.noteTypes).map(([name, t]) => [name, t.id]),
            );
        case "modelFieldNames": {
            const type = w.noteTypes[p.modelName];
            if (!type) throw new Error(`model was not found: ${p.modelName}`);
            return type.fields;
        }
        case "findNotes": {
            const mid = /^mid:(\d+)$/.exec(p.query);
            if (mid)
                return [...w.stubs.values()]
                    .filter((s) => w.noteTypes[s.model]?.id === Number(mid[1]))
                    .map((s) => s.note);
            const deck = /did:(\d+)/.exec(p.query);
            if (!deck) throw new Error(`unexpected findNotes ${p.query}`);
            const id = Number(deck[1]);
            return [
                ...[...w.stubs.values()]
                    .filter((s) => s.deck === id)
                    .map((s) => s.note),
                ...w.otherNotes.filter((n) => n.deck === id).map((n) => n.note),
            ];
        }
        case "notesInfo":
            return p.notes.map((note) => {
                const stub = [...w.stubs].find(([, s]) => s.note === note);
                if (stub) {
                    const [cardId, s] = stub;
                    return {
                        noteId: note,
                        modelName: s.model,
                        fields: fields(s),
                        cards: [cardId],
                    };
                }
                const other = w.otherNotes.find((n) => n.note === note);
                if (!other) return {};
                return {
                    noteId: note,
                    modelName: other.model,
                    fields: {
                        Front: { value: "", order: 0 },
                        Back: { value: "", order: 1 },
                    },
                    cards: [],
                };
            });
        case "deckNameFromId":
            return "Bunpro";
        case "modelNameFromId":
            return "Bunpro stub";
        case "addNote": {
            // A new card: queue 0, no due date yet.
            const f = p.note.fields;
            const gp = Number(f.ReviewableId);
            w.stubs.set(gp * 100, {
                note: gp * 100 + 1,
                reviewId: Number(f.ReviewId),
                gp,
                queue: 0,
                cardType: 0,
                due: 0,
                isDue: false,
                counts: f.BridgeState,
                goodIvl: 10,
                reps: 0,
                lapses: 0,
                factor: 0,
                name: f.Name ?? "",
                type: "GrammarPoint",
                deck: 1,
                model: "Bunpro stub",
            });
            w.anki.push(`add ${gp * 100 + 1}`);
            return gp * 100 + 1;
        }
        case "modelNames":
            return Object.keys(w.noteTypes);
        case "getDeckConfig": {
            // False for a filtered deck and for one that doesn't exist.
            const name = sameName(Object.keys(w.decks), p.deck);
            const id = name === undefined ? undefined : w.deckPresets[name];
            if (id === undefined) return false;
            return structuredClone(found(w.presets.get(id), `preset ${id}`));
        }
        case "createDeck": {
            const existing = sameName(Object.keys(w.decks), p.deck);
            if (existing !== undefined) return w.decks[existing];
            const id = Math.max(...Object.values(w.decks)) + 1;
            w.decks[p.deck] = id;
            w.deckPresets[p.deck] = 1;
            w.anki.push(`create deck ${p.deck}`);
            return id;
        }
        case "deleteDecks":
            if (!p.cardsToo)
                throw new Error(
                    "Since Anki 2.1.28 it's not possible to delete decks without deleting cards as well",
                );
            w.decks = Object.fromEntries(
                Object.entries(w.decks).filter(([n]) => !p.decks.includes(n)),
            );
            w.anki.push(`delete decks ${p.decks.join()}`);
            return null;
        case "cloneDeckConfigId": {
            const from = w.presets.get(p.cloneFrom);
            if (!from) return false;
            const id = Math.max(...w.presets.keys()) + 1;
            w.presets.set(id, { ...structuredClone(from), id, name: p.name });
            w.anki.push(`clone preset ${p.cloneFrom} as ${id}`);
            return id;
        }
        case "setDeckConfigId":
            if (!w.presets.has(p.configId)) return false;
            for (const d of p.decks) {
                const name = sameName(Object.keys(w.decks), d);
                if (name === undefined) return false;
                w.deckPresets[name] = p.configId;
            }
            w.anki.push(`set preset ${p.decks.join()} ${p.configId}`);
            return true;
        case "removeDeckConfigId":
            // The default preset can't be removed either.
            if (p.configId === 1 || !w.presets.has(p.configId)) return false;
            w.presets.delete(p.configId);
            for (const [d, id] of Object.entries(w.deckPresets))
                if (id === p.configId) w.deckPresets[d] = 1;
            w.anki.push(`remove preset ${p.configId}`);
            return true;
        case "saveDeckConfig":
            // As a failure, though there is only nothing to save.
            if (isDeepStrictEqual(w.presets.get(p.config.id), p.config))
                return false;
            w.presets.set(p.config.id, structuredClone(p.config));
            w.anki.push(`save preset ${p.config.id}`);
            return true;
        case "createModel": {
            if (p.cardTemplates.length === 0)
                throw new Error(
                    "Must provide at least one card for cardTemplates",
                );
            if (sameName(Object.keys(w.noteTypes), p.modelName) !== undefined)
                throw new Error("Model name already exists");
            const id =
                Math.max(...Object.values(w.noteTypes).map((t) => t.id)) + 1;
            w.noteTypes[p.modelName] = { id, fields: p.inOrderFields };
            w.anki.push(`create note type ${p.modelName}`);
            return { id, name: p.modelName };
        }
        case "deleteNotes":
            for (const [card, s] of w.stubs)
                if (p.notes.includes(s.note)) w.stubs.delete(card);
            w.anki.push(`delete notes ${p.notes.join()}`);
            return null;
        case "setDueDate": {
            // "3", or "3-5" (a random day in it for each card), either with "!".
            const days =
                typeof p.days === "string"
                    ? /^(\d+)(?:-(\d+))?!?$/.exec(p.days)
                    : null;
            if (!days) throw new Error(`invalid days: ${p.days}`);
            const [, first, last = first] = days;
            const low = Math.min(Number(first), Number(last));
            const span = Math.abs(Number(last) - Number(first)) + 1;
            for (const card of p.cards) {
                // Unknown cards are skipped, still answering true.
                const s = w.stubs.get(card);
                if (!s) continue;
                s.queue = 2;
                s.cardType = 2;
                s.due = DAY0 + low + Math.floor(Math.random() * span);
                // Anki logs a manual reschedule with ease 0.
                w.reviewLog.push({
                    cardId: card,
                    id: Math.max(Date.now(), (w.reviewLog.at(-1)?.id ?? 0) + 1),
                    ease: 0,
                });
                if (s.factor === 0) s.factor = 2500;
            }
            w.anki.push(`due ${p.cards.join()} in ${p.days}`);
            return true;
        }
        case "forgetCards":
            for (const card of p.cards) {
                // As in Anki: back to the new queue, with a place, not a date.
                const s = w.stubs.get(card);
                if (!s) continue;
                s.queue = 0;
                s.cardType = 0;
                s.due = 1;
                s.isDue = false;
            }
            w.anki.push(`forget ${p.cards.join()}`);
            return null;
        case "setSpecificValueOfCard": {
            if (!p.warning_check) return false; // ivl, reps and lapses are protected
            const s = stubOf(p.card);
            s.goodIvl = found(p.newValues[p.keys.indexOf("ivl")], "ivl");
            const value = (key: string) => p.newValues[p.keys.indexOf(key)];
            s.factor = value("factor") ?? s.factor;
            s.reps = value("reps") ?? s.reps;
            s.lapses = value("lapses") ?? s.lapses;
            w.anki.push(`values ${p.card} ${p.newValues.join()}`);
            // One true for the whole call, whatever the keys.
            return [true];
        }
        case "multi":
            return p.actions.map((a) => {
                try {
                    return { result: v6(a.action, a.params), error: null };
                } catch (e) {
                    return { result: null, error: (e as Error).message };
                }
            });
        default:
            throw new Error(`unexpected AnkiConnect action ${action}`);
    }
}

/** cards.get's `scheduling` for a stub. */
function scheduling(s: Stub) {
    const counts = {
        repetitions: s.reps,
        lapses: s.lapses,
        sm2EasePermille: s.factor,
    };
    // Not yet scheduled: a place in the new queue.
    if (s.queue === 0)
        return {
            type: "new",
            due: { kind: "position", position: 1 },
            intervalDays: 0,
            ...counts,
            fsrsMemory: null,
        };
    if (s.queue === 1)
        return {
            type: "relearning",
            intervalDays: 1,
            due: {
                kind: "timestamp",
                at: new Date(s.due * 1000).toISOString(),
            },
            ...counts,
        };
    return {
        // Queue 3: an interday learning step, due on a day.
        type: s.queue === 3 ? "learning" : "review",
        intervalDays: s.goodIvl,
        due: { kind: "day", day: s.due },
        ...counts,
        fsrsMemory: s.memory
            ? {
                  stabilityDays: s.memory.stability,
                  difficulty: s.memory.difficulty,
              }
            : null,
    };
}

function rpc(method: string, p: AnkiParams): unknown {
    const replaced = runBefore(method);
    if (replaced !== undefined) return replaced;
    if (method === "collection.get")
        return { scheduler: world().fsrs ? "fsrs" : "sm2" };
    if (method === "statistics.getToday")
        return {
            day: ankiToday(),
            nextDayAt: new Date(nextDayAt()).toISOString(),
            // The fake's clock is always in day DAY0 (see dayStart).
            ...(world().oldAnkiConnect ? {} : { dayNumber: DAY0 }),
        };
    if (method === "cards.get") {
        if (Number(p.id) === DAY_CARD)
            return {
                scheduling: {
                    type: "review",
                    due: { kind: "day", day: DAY0 + world().dayCardOffset },
                },
            };
        return { scheduling: scheduling(stubOf(Number(p.id))) };
    }
    throw new Error(`unexpected AnkiConnect method ${method}`);
}

/** Anki did the request, but no reply reaches the script. */
export class LostReply extends Error {}

export function anki(path: string, raw: unknown): unknown {
    const body = raw as AnkiBody;
    if (path === "/api/v1") {
        try {
            return { result: rpc(body.method, body.params) };
        } catch (e) {
            return { error: { message: (e as Error).message } };
        }
    }
    try {
        return { result: v6(body.action, body.params), error: null };
    } catch (e) {
        if (e instanceof LostReply) throw e;
        return { result: null, error: (e as Error).message };
    }
}
