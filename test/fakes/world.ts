/**
 * A fake Bunpro and AnkiConnect for the tests, reached through the fake
 * GM_xmlhttpRequest (./gm.ts), so the script's own request code runs.
 *
 * The state lives on globalThis: each test loads the script's modules afresh
 * (vi.resetModules), and the fakes must outlive that, as Tampermonkey's
 * storage and the two servers outlive a page load.
 */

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
    /** Accuracy in whole percent (Bunpro truncates). */
    acc: number;
    /** updated_at in ms; absent → not sent (the settle guard doesn't apply). */
    updated?: number | undefined;
}

interface Stub {
    note: number;
    reviewId: number;
    gp: number;
    /** Anki queue: 1 intraday (re)learning, 2 review, -1 suspended, … */
    queue: number;
    /** Day number, or epoch seconds for queue 1. */
    due: number;
    isDue: boolean;
    /** The BunproCounts field's text, or undefined if the note type lacks it. */
    counts: string | undefined;
    /** Interval Anki gives on Good, in days. */
    goodIvl: number;
}

export interface World {
    gm: Map<string, unknown>;
    reviews: Map<number, Review>;
    stubs: Map<number, Stub>;
    /** Bunpro writes, e.g. "set 10 4". */
    bunpro: string[];
    /** Anki writes, e.g. "answer 100 3", "counts 101 6/0". */
    anki: string[];
    notices: { kind: string; text: string }[];
    refreshes: number;
    userId: number;
    /** AnkiConnect not running. */
    ankiDown: boolean;
    /** Review IDs whose set_streak fails (HTTP 500). */
    failSet: Set<number>;
    /** Card IDs whose answers Anki refuses. */
    refuse: Set<number>;
    /** Answers Anki takes before refusing the rest (all by default). */
    answersLeft: number;
    /** No review card tells Anki's day number. */
    dayUnknown: boolean;
    /** Runs once, on the next hydrate request (to act "meanwhile"). */
    onHydrate: (() => void) | null;
    /**
     * Runs once, just before the next AnkiConnect action or method of that
     * name: throwing fails it, returning a value replaces Anki's reply.
     */
    before: Partial<Record<Hookable, () => unknown>>;
}

/** The AnkiConnect actions and methods `before` can hook. */
const HOOKABLE = [
    "findCards",
    "cardsInfo",
    "answerCards",
    "updateNoteFields",
    "addNote",
    "cards.get",
    "statistics.getToday",
] as const;
type Hookable = (typeof HOOKABLE)[number];

declare global {
    var __world: World;
}

export function resetWorld(): World {
    globalThis.__world = {
        gm: new Map(),
        reviews: new Map(),
        stubs: new Map(),
        bunpro: [],
        anki: [],
        notices: [],
        refreshes: 0,
        userId: 1,
        ankiDown: false,
        failSet: new Set(),
        refuse: new Set(),
        answersLeft: Infinity,
        dayUnknown: false,
        onHydrate: null,
        before: {},
    };
    return globalThis.__world;
}

export const world = () => globalThis.__world;

/** Runs `act` just before the `n`th hydrate request from now (1: the next). */
export function atHydrate(n: number, act: () => void): void {
    let left = n;
    const hook = () => {
        if (--left === 0) act();
        else world().onHydrate = hook;
    };
    world().onHydrate = hook;
}

/** Counts as the script stores them; "s/m" or "s/m at" for short. */
export function countsJson(short: string): string {
    const m = /^(\d+)\/(\d+)(?: (\d+))?$/.exec(short);
    if (!m) throw new Error(`bad counts ${short}`);
    return JSON.stringify({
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
    queue?: number;
    due?: number;
    isDue?: boolean;
    /** Short counts ("10/1"); default: Bunpro's own. null: empty field. */
    counts?: string | null;
    /** The field's text as given. */
    rawCounts?: string;
    goodIvl?: number;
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
        });
        const own = `${studied}/${Math.floor(studied * (1 - acc / 100) + 1e-9)}`;
        w.stubs.set(x.gp * 100, {
            note: x.gp * 100 + 1,
            reviewId: x.gp * 10,
            gp: x.gp,
            queue: x.queue ?? 2,
            due: x.due ?? DAY0,
            isDue: x.isDue ?? false,
            counts:
                x.rawCounts ??
                (x.counts === null ? "" : countsJson(x.counts ?? own)),
            goodIvl: x.goodIvl ?? 10,
        });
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

/** Anki's "Next day starts at" hour. */
const ROLLOVER_HOUR = 4;

/** When Anki's next day starts: the next 4 AM. */
function nextDayAt(): number {
    const at = new Date();
    if (at.getHours() >= ROLLOVER_HOUR) at.setDate(at.getDate() + 1);
    at.setHours(ROLLOVER_HOUR, 0, 0, 0);
    return at.getTime();
}
const ankiToday = () => localDate(nextDayAt() - D);
/** When Anki's day `dayNumber` starts. */
export const dayStart = (dayNumber: number) =>
    nextDayAt() + (dayNumber - DAY0 - 1) * D;

/** Bunpro: short stages round down to the hour, longer ones to 3 AM. */
function bunproNext(now: number, stage: number): number {
    const seconds = STAGE[stage];
    if (seconds === undefined) throw new Error(`no stage ${stage}`);
    const at = new Date(now + seconds * 1000);
    if (seconds < 86400) {
        at.setMinutes(0, 0, 0);
        return at.getTime();
    }
    if (at.getHours() < 3) at.setDate(at.getDate() - 1);
    at.setHours(3, 0, 0, 0);
    return at.getTime();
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
    action_type: string;
    review_ids: number[];
    new_streak: number;
}
interface AnkiParams {
    query: string;
    cards: number[];
    answers: { cardId: number; ease: number }[];
    /** updateNoteFields' note; addNote's has no id and all the fields. */
    note: {
        id: number;
        fields: {
            BunproCounts?: string;
            ReviewId?: string;
            ReviewableId?: string;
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

export function bunpro(
    method: string,
    path: string,
    raw: unknown,
): [number, unknown] {
    const w = world();
    const body = raw as BunproBody;
    // The methods the real API takes; any other is a script bug.
    const expected = {
        "/user": "GET",
        "/reviews/hydrate_reviewables": "POST",
        "/reviews/update_via_action_type": "PATCH",
    }[path];
    if (expected && method !== expected) return [405, null];
    if (path === "/user")
        return [
            200,
            {
                user: {
                    data: {
                        attributes: {
                            id: w.userId,
                            username: `user${w.userId}`,
                        },
                    },
                },
            },
        ];
    if (path === "/reviews/hydrate_reviewables") {
        const hook = w.onHydrate;
        w.onHydrate = null;
        hook?.();
        const data = body.reviewables.flatMap(([t, id]) => {
            const r = w.reviews.get(id);
            if (!r) return [];
            return [
                {
                    id: String(r.id),
                    attributes: {
                        reviewable_type: t,
                        reviewable_id: id,
                        streak: r.streak,
                        next_review:
                            r.next === null
                                ? null
                                : new Date(r.next).toISOString(),
                        times_studied: r.studied,
                        accuracy: r.acc,
                        complete: true,
                        ...(r.updated
                            ? {
                                  updated_at: new Date(r.updated).toISOString(),
                              }
                            : {}),
                    },
                },
            ];
        });
        return [200, { data }];
    }
    if (
        path === "/reviews/update_via_action_type" &&
        body.action_type === "set_streak"
    ) {
        const id = only(body.review_ids);
        if (w.failSet.has(id)) return [500, null];
        for (const r of w.reviews.values()) {
            if (r.id !== id) continue;
            const raise = body.new_streak > r.streak;
            r.streak = body.new_streak;
            r.next = raise
                ? bunproNext(Date.now(), r.streak)
                : Date.now() - 1000;
            if (r.updated) r.updated = Date.now();
            w.bunpro.push(`set ${id} ${r.streak}`);
        }
        return [200, {}];
    }
    return [404, null];
}

// ---- AnkiConnect ----------------------------------------------------------

/** A card that only tells the day-number lookup what today is. */
const DAY_CARD = 999_999;

function stubOf(cardId: number): Stub {
    const s = world().stubs.get(cardId);
    if (!s) throw new Error(`no card ${cardId}`);
    return s;
}

function fields(s: Stub) {
    return {
        ReviewId: { value: String(s.reviewId), order: 0 },
        ReviewableType: { value: "GrammarPoint", order: 1 },
        ReviewableId: { value: String(s.gp), order: 2 },
        Name: { value: `gp${s.gp}`, order: 3 },
        Link: { value: "", order: 4 },
        // Note types from before 0.2.0 lack it.
        ...(s.counts === undefined
            ? {}
            : { BunproCounts: { value: s.counts, order: 5 } }),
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
    // Syncing asks for active cards only (-is:suspended -is:buried).
    const all = [...w.stubs].filter(([, s]) => s.queue >= 0);
    switch (action) {
        case "findCards": {
            const q = p.query;
            const dayProbe = /prop:due=(-?\d+)/.exec(q);
            if (dayProbe)
                return !w.dayUnknown && Number(dayProbe[1]) === 0
                    ? [DAY_CARD]
                    : [];
            const nid = /nid:(\d+)/.exec(q);
            if (nid)
                return [...w.stubs]
                    .filter(([, s]) => s.note === Number(nid[1]))
                    .map(([c]) => c);
            const gp = /ReviewableId:(\d+)/.exec(q);
            if (gp)
                return [...w.stubs]
                    .filter(([, s]) => s.gp === Number(gp[1]))
                    .map(([c]) => c);
            const rid = /ReviewId:(\d+)/.exec(q);
            if (rid)
                return [...w.stubs]
                    .filter(([, s]) => s.reviewId === Number(rid[1]))
                    .map(([c]) => c);
            if (q.includes("is:due"))
                return all.filter(([, s]) => s.isDue).map(([c]) => c);
            if (q.includes("-is:new")) return all.map(([c]) => c);
            return [];
        }
        case "cardsInfo":
            return p.cards.map((c) => {
                const s = stubOf(c);
                return {
                    cardId: c,
                    note: s.note,
                    queue: s.queue,
                    due: s.due,
                    interval: s.goodIvl,
                    type: 2,
                    fields: fields(s),
                };
            });
        case "answerCards": {
            const { cardId, ease } = only(p.answers);
            const s = stubOf(cardId);
            if (w.refuse.has(cardId) || s.queue < 0 || w.answersLeft <= 0)
                return [false];
            w.answersLeft--;
            w.anki.push(`answer ${cardId} ${ease}`);
            if (ease === 3) {
                s.queue = 2;
                s.due = DAY0 + s.goodIvl;
                s.isDue = false;
            } else {
                s.queue = 1;
                s.due = Math.floor(Date.now() / 1000) + 600;
                s.isDue = true;
            }
            return [true];
        }
        case "updateNoteFields": {
            const s = [...w.stubs.values()].find((x) => x.note === p.note.id);
            if (!s) throw new Error("no note");
            const f = p.note.fields;
            if (f.BunproCounts !== undefined) {
                if (s.counts === undefined)
                    throw new Error(
                        'Field "BunproCounts" not found in current note',
                    );
                s.counts = f.BunproCounts;
                const j = JSON.parse(s.counts) as StoredCounts;
                w.anki.push(
                    `counts ${s.note} ${j.times_studied}/${j.misses}${j.forwarded_at ? ` ${Date.parse(j.forwarded_at)}` : ""}`,
                );
            }
            if (f.ReviewId) s.reviewId = Number(f.ReviewId);
            return null;
        }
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
                due: 0,
                isDue: false,
                counts: f.BunproCounts,
                goodIvl: 10,
            });
            w.anki.push(`add ${gp * 100 + 1}`);
            return gp * 100 + 1;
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

function rpc(method: string, p: AnkiParams): unknown {
    const replaced = runBefore(method);
    if (replaced !== undefined) return replaced;
    if (method === "statistics.getToday")
        return {
            day: ankiToday(),
            nextDayAt: new Date(nextDayAt()).toISOString(),
        };
    if (method === "cards.get") {
        if (Number(p.id) === DAY_CARD)
            return {
                scheduling: { type: "review", due: { kind: "day", day: DAY0 } },
            };
        const s = stubOf(Number(p.id));
        return {
            scheduling:
                s.queue === 1
                    ? {
                          type: "relearning",
                          intervalDays: 1,
                          due: {
                              kind: "timestamp",
                              at: new Date(s.due * 1000).toISOString(),
                          },
                      }
                    : {
                          // Queue 3: an interday learning step, due on a day.
                          type: s.queue === 3 ? "learning" : "review",
                          intervalDays: s.goodIvl,
                          due: { kind: "day", day: s.due },
                      },
        };
    }
    throw new Error(`unexpected AnkiConnect method ${method}`);
}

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
        return { result: null, error: (e as Error).message };
    }
}

/** The stage re-parking should pick: the lowest whose release isn't before `wanted`, at most 11. */
export function expectedStage(wanted: number): number {
    for (let stage = 1; stage < 11; stage++)
        if (bunproNext(Date.now(), stage) >= wanted) return stage;
    return 11;
}
