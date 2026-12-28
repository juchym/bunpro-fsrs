/**
 * `pnpm test:bunpro:write` without the network: its guard, its checks and the
 * whole run against a small in-memory Bunpro under a stubbed `fetch`. The
 * script's requests go through the live run's `$`, guard and all.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { bunproRequest } from "@/bunpro/api";
import { fetchRecordsFor, type ReviewFound } from "@/bunpro/items";

import { sessionProblems, totalDueVocab } from "./live/checks";
import {
    allowWrites,
    forbidWrites,
    GM_xmlhttpRequest,
    idle,
    together,
} from "./live/gm";
import type { WriteGuard } from "./live/guard";
import {
    answerAfterMisses,
    answerAfterStageChange,
    answerCorrectly,
    passMovedInNewSession,
    passMovedInSession,
    prepare,
    restore,
    reviewSession,
    type Run,
    sessionBlocker,
    stages,
} from "./live/scenarios";
import { type Whitelisted, WHITELIST } from "./live/whitelist";

vi.mock("$", () => import("./live/gm"));

/** What happens while the live `$` waits, beyond the clock moving on. */
let duringWait: (ms: number) => void;
// Waits return at once, and the fake Date moves on by as long.
vi.mock("node:timers/promises", () => ({
    setTimeout: (ms: number) => {
        vi.setSystemTime(Date.now() + ms);
        duringWait(ms);
        return Promise.resolve();
    },
}));

const API = "https://api.bunpro.jp/api/frontend";
const PATCH = `${API}/reviews/update_via_action_type`;
const SESSION = `${API}/reviews/quiz_index?only_review=Vocab`;
const NOW = Date.parse("2026-12-25T10:30:00Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Days to each stage, as Bunpro has them. */
const DAYS = [0, 1 / 6, 1 / 3, 1, 2, 4, 8, 12, 24, 48, 96, 176, 730];

interface Item {
    type: string;
    id: number;
    reviewId: number;
    streak: number;
    next: number | null;
    removed: boolean;
    studied: number;
    accuracy: number | null;
    started: string;
    fsrs?: boolean;
    misses?: number;
    /** How its last answer was counted. */
    answered?: "correct" | "pass";
    /** Its stage was set while it waited for its wrap-up. */
    movedInWrapup?: boolean;
}

interface Call {
    method: string;
    path: string;
    action: unknown;
    stage: unknown;
    /** When it arrived, by the fake Date. */
    at: number;
}

/**
 * "fail": a 500, "limit": a 429, a number: that status, all with nothing done.
 * "lose": done, but no reply arrives; "stall": done, but the reply takes too
 * long.
 */
type Fault = (
    call: Call,
) => "fail" | "limit" | "lose" | "stall" | 502 | 503 | 504 | null;

let items: Item[];
/** How many days ahead the fake dates a raise to each stage. */
let days: number[];
let calls: Call[];
let fault: Fault;
/** The ID of the last session opened. */
let session: number;
let history: {
    reviewId: number;
    correct: boolean;
    session: number;
    /** Its hour, ms, if not this one. */
    hour?: number;
}[];
/** Answers whose reply isn't out yet. */
let unanswered: Set<string>;
/** The answers that arrived while the same one was unanswered. */
let atOnce: string[];
/** The misses two sent at once count: Bunpro has shown 1 and 2. */
let missesAtOnce: number;
/** What the fake does wrong: a way Bunpro could differ from what's expected. */
let miscount:
    | `${"correct" | "pass"} ${"at once" | "later"}`
    | "history"
    | "a miss in history"
    | "a miss raises the stage"
    | "no raise"
    | "no next review"
    | "a copy moves the next review"
    | "a raise loses the count"
    | "a lowering loses the count"
    | "a move changes startedAt"
    | "a move changes accuracy"
    | "a lowering isn't due"
    | "an answer counted as two"
    | "an answer twice in history"
    | "a miss counts"
    | "a miss pending twice"
    | null;
/**
 * What Bunpro may do to an item whose stage is set in its wrap-up: not known, so
 * each scenario must get through all of these.
 */
let wrapupMove: {
    clearsMisses: boolean;
    /** What happens to its pass. */
    pass: "counted" | "not counted" | "refused";
    /** Where a new session has it. */
    list: "pending_wrapup" | "pending_attempt" | "neither";
};
/** An answer the fake refuses, as a 422. */
const REFUSED = Symbol("refused");
/** Removing an item leaves this counted, though Bunpro's doesn't. */
let survives: { studied?: number; misses?: number };

const item = ({ id }: Whitelisted): Item => {
    const found = items.find((i) => i.id === id);
    if (!found) throw new Error(`no item ${id}`);
    return found;
};
// By position: nothing here depends on which words are listed.
const first = () => item(WHITELIST[0]);
const second = () => item(WHITELIST[1]);

/** IDs from here on are no listed item's. */
const UNLISTED = Math.max(...WHITELIST.map((w) => w.id)) + 1;

const record = (i: Item) => ({
    id: String(i.reviewId),
    attributes: {
        reviewable_type: i.type,
        reviewable_id: i.id,
        streak: i.streak,
        next_review: i.next === null ? null : new Date(i.next).toISOString(),
        times_studied: i.studied,
        accuracy: i.accuracy,
        complete: !i.removed,
        started_studying_at: i.started,
        review_misses: i.misses ?? 0,
        is_fsrs: i.fsrs ?? false,
    },
});

const dueVocab = () =>
    items.filter(
        (i) => i.type === "Vocab" && i.next !== null && i.next <= Date.now(),
    );

/** A request's body as an object; reads fields without trusting them. */
const fields = (body: unknown) => {
    const parsed: unknown = typeof body === "string" ? JSON.parse(body) : {};
    return (key: string): unknown =>
        typeof parsed === "object" && parsed !== null
            ? (Reflect.get(parsed, key) as unknown)
            : undefined;
};

function answer(path: string, field: (key: string) => unknown): unknown {
    if (path === "/user")
        return {
            user: { data: { attributes: { id: 1, username: "u" } } },
        };
    if (path === "/reviews/hydrate_reviewables") {
        const wanted = JSON.stringify(field("reviewables"));
        return {
            data: items
                .filter((i) => wanted.includes(`["${i.type}",${i.id}]`))
                .map(record),
        };
    }
    if (path === "/user/due")
        return { data: { total_due_vocab: dueVocab().length } };
    if (path === "/user_stats/review_queue")
        return items.flatMap((i) =>
            i.next === null
                ? []
                : [
                      {
                          reviewable: {
                              data: {
                                  attributes: {
                                      id: i.id,
                                      type_pascal: i.type,
                                  },
                              },
                          },
                          next_review: new Date(i.next).toISOString(),
                      },
                  ],
        );
    if (path === "/reviews/quiz_index") return quizIndex();
    if (path === "/reviews/update_via_action_type") return change(field);
    if (path.startsWith("/summary/"))
        return summary(path === "/summary/last_session");
    const answered = /^\/reviews\/(\d+)\/update$/.exec(path);
    if (answered) return answerReview(Number(answered[1]), field);
    throw new Error(`no fake for ${path}`);
}

function quizIndex(): unknown {
    const moved = items.filter((i) => i.movedInWrapup);
    const due = dueVocab().filter((i) => !i.movedInWrapup);
    const attempt =
        wrapupMove.list === "pending_attempt" ? [...due, ...moved] : due;
    const wrapup = wrapupMove.list === "pending_wrapup" ? moved : [];
    const entries = (of: Item[]) => of.map((i) => ({ data: record(i) }));
    return {
        review_session_id: ++session,
        pending_wrapup: entries(wrapup),
        pending_attempt: entries(attempt),
        total_pending_attempt_count: attempt.length,
        total_pending_wrapup_count: wrapup.length,
    };
}

/** Both history routes, all within 24 hours and filed under this hour. */
function summary(lastOnly: boolean): unknown {
    const last = history.at(-1)?.session;
    const shown = history.filter((h) => !lastOnly || h.session === last);
    const stamp = (ms: number) =>
        `${new Date(ms).toISOString().slice(0, 13).replace("T", " ")}:00:00 +0000`;
    return {
        history_objects: shown.map((h) => ({
            id: h.reviewId,
            type: "review",
            status: h.correct,
            time: stamp(h.hour ?? Date.now()),
        })),
        review_sessions: {
            data: [...new Set(shown.map((h) => String(h.session)))].map(
                (id) => ({ id }),
            ),
        },
    };
}

const fileAnswer = (i: Item, correct: boolean) =>
    history.push({ reviewId: i.reviewId, correct, session });

/** A passed review: a wrap-up's doesn't raise the stage. */
function count(i: Item, how: "correct" | "pass"): void {
    i.answered = how;
    i.studied += miscount === "an answer counted as two" ? 2 : 1;
    i.accuracy = how === "correct" ? 100 : 0;
    i.misses = 0;
    if (how === "correct" && miscount !== "no raise") i.streak++;
    i.next = miscount === "no next review" ? null : Date.now() + DAY;
    fileAnswer(i, how === "correct");
    if (miscount === "an answer twice in history")
        fileAnswer(i, how === "correct");
}

/**
 * An answer, as Bunpro counts it. A copy sent "at once" is one that arrives
 * before the reply to the first is out, here a microtask after its request:
 * requests started together arrive before that, awaited ones after it. The
 * reply (the rest of the session) isn't read, so it's null unless refused.
 */
function answerReview(
    reviewId: number,
    field: (key: string) => unknown,
): typeof REFUSED | null {
    const i = items.find((x) => x.reviewId === reviewId);
    if (!i || i.removed) throw new Error(`no review ${reviewId} to answer`);
    if (field("review_session_id") !== session)
        throw new Error("another session");
    const correct = field("correct") === true;
    const key = `${correct ? "right" : "wrong"} ${reviewId}`;
    const together = unanswered.has(key);
    if (together) atOnce.push(key);
    unanswered.add(key);
    queueMicrotask(() => unanswered.delete(key));
    const when = together ? "at once" : "later";
    const due = i.next !== null && i.next <= Date.now();

    if (correct && i.movedInWrapup) {
        if (wrapupMove.pass === "refused") return REFUSED;
        if (wrapupMove.pass === "counted")
            count(i, i.misses ? "pass" : "correct");
    } else if (!correct) {
        if (!due) throw new Error(`${reviewId} isn't due`);
        if (together) {
            i.misses = (i.misses ?? 0) + missesAtOnce - 1;
            return null;
        }
        if (!i.misses) i.streak = Math.max(i.streak - 1, 0);
        i.misses = (i.misses ?? 0) + 1;
        if (miscount === "a miss raises the stage") i.streak = 1;
        if (miscount === "a miss in history") fileAnswer(i, false);
        if (miscount === "a miss counts") i.studied++;
        if (miscount === "a miss pending twice") i.misses++;
    } else if (due) {
        count(i, i.misses ? "pass" : "correct");
    } else {
        // A copy of the answer that passed it.
        if (!i.answered) throw new Error(`${reviewId} isn't due`);
        if (miscount === `${i.answered} ${when}`) count(i, i.answered);
        if (miscount === "history") fileAnswer(i, i.answered === "correct");
        if (miscount === "a copy moves the next review" && !together)
            i.next = (i.next ?? 0) + HOUR;
    }
    return null;
}

function change(field: (key: string) => unknown): unknown {
    const action = field("action_type");
    const pairs = JSON.stringify(field("reviewables"));
    const ids = JSON.stringify(field("review_ids"));
    const target = items.find((i) => {
        const named = pairs === `[["${i.type}",${i.id}]]`;
        const identified = ids === `[${i.reviewId}]`;
        if (action === "add") return named && i.removed;
        if (action === "remove") return named && identified && !i.removed;
        return identified && !i.removed;
    });
    if (!target) throw new Error(`no review to ${String(action)}`);
    if (action === "set_streak") {
        if (target.misses) {
            target.movedInWrapup = true;
            if (wrapupMove.clearsMisses) target.misses = 0;
        }
        const stage = Number(field("new_streak"));
        const raised = stage > target.streak;
        const at = Date.now() + (days[stage] ?? 0) * DAY;
        target.next = raised ? at - (at % HOUR) : Date.now() - 1000;
        target.streak = stage;
        if (!raised && miscount === "a lowering isn't due")
            target.next = Date.now() + DAY;
        if (miscount === `a ${raised ? "raise" : "lowering"} loses the count`)
            target.studied = 0;
        if (miscount === "a move changes startedAt")
            target.started = new Date().toISOString();
        if (miscount === "a move changes accuracy") target.accuracy = 0;
    } else {
        target.removed = action === "remove";
        target.movedInWrapup = false;
        target.streak = 0;
        target.next = action === "remove" ? null : Date.now();
        target.started = new Date().toISOString();
        if (action === "remove")
            Object.assign(target, {
                studied: 0,
                accuracy: null,
                misses: 0,
                ...survives,
            });
    }
    return { data: [record(target)] };
}

const fakeFetch = vi.fn((url: URL, init: RequestInit): Promise<Response> => {
    const path = url.pathname.replace("/api/frontend", "");
    const field = fields(init.body);
    const call = {
        method: init.method ?? "",
        path,
        // An answer is named by what it says and for which review.
        action: path.endsWith("/update")
            ? `${field("correct") === true ? "right" : "wrong"} ${path.split("/")[2]}`
            : field("action_type"),
        stage: field("new_streak"),
        at: Date.now(),
    };
    calls.push(call);
    const faulty = fault(call);
    if (faulty === "fail")
        return Promise.resolve(new Response(null, { status: 500 }));
    if (faulty === "limit")
        return Promise.resolve(new Response(null, { status: 429 }));
    if (typeof faulty === "number")
        return Promise.resolve(new Response(null, { status: faulty }));
    const reply = answer(path, field);
    if (reply === REFUSED)
        return Promise.resolve(new Response(null, { status: 422 }));
    if (faulty === "stall")
        return Promise.reject(new DOMException("too slow", "TimeoutError"));
    return faulty === "lose"
        ? Promise.reject(new TypeError("fetch failed"))
        : Promise.resolve(new Response(JSON.stringify(reply)));
});

const writes = () => calls.filter((c) => c.action !== undefined);
const answers = () => calls.filter((c) => c.path.endsWith("/update"));
const sessions = () => calls.filter((c) => c.path === "/reviews/quiz_index");

/** True the first time the call matches. */
const once = (
    matches: (call: Call) => boolean,
    how: NonNullable<ReturnType<Fault>>,
) => {
    let used = false;
    return (call: Call) => {
        if (used || !matches(call)) return null;
        used = true;
        return how;
    };
};

/** A review of an unlisted word, due now. */
const other = (): Item => ({
    ...review("Vocab", UNLISTED, 99, 3),
    next: NOW,
});

const review = (
    type: string,
    id: number,
    reviewId: number,
    streak: number,
): Item => ({
    type,
    id,
    reviewId,
    streak,
    next: NOW + 3 * DAY,
    removed: false,
    studied: 2,
    accuracy: 50,
    started: "2026-12-01T00:00:00.000Z",
});

/** The listed words, each added once and removed with no review done. */
const listed = (): Item[] =>
    WHITELIST.map(({ type, id }, n) => ({
        ...review(type, id, 11 * (n + 2), 0),
        next: null,
        removed: true,
        studied: 0,
        accuracy: null,
    }));

const log = vi.fn<(line: string) => void>();
const printed = () => log.mock.calls.map(([line]) => line).join("\n");

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    items = listed();
    days = [...DAYS];
    calls = [];
    fault = () => null;
    session = 0;
    history = [];
    unanswered = new Set();
    atOnce = [];
    missesAtOnce = 1;
    miscount = null;
    wrapupMove = {
        clearsMisses: false,
        pass: "counted",
        list: "pending_wrapup",
    };
    survives = {};
    duringWait = () => undefined;
    fakeFetch.mockClear();
    vi.stubGlobal("fetch", fakeFetch);
    log.mockClear();
    vi.spyOn(console, "log").mockImplementation(log);
});

afterEach(() => {
    forbidWrites();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

const send = (method: string, url: string, data?: string) =>
    GM_xmlhttpRequest({
        method,
        url,
        ...(data === undefined ? {} : { data }),
        onload: () => undefined,
        onerror: () => undefined,
        ontimeout: () => undefined,
    });

const found = async (of: Whitelisted): Promise<ReviewFound> => {
    const [record] = await fetchRecordsFor([of]);
    if (!record) throw new Error("no record");
    return record;
};

/** A permission with every listed item registered. */
async function permission(): Promise<WriteGuard> {
    const records: ReviewFound[] = [];
    for (const listedItem of WHITELIST) records.push(await found(listedItem));
    const guard = allowWrites();
    for (const r of records) guard.register(r.review.item, r);
    fakeFetch.mockClear();
    return guard;
}

const [{ id: FIRST }, { id: SECOND }] = WHITELIST;

const setStreakBody = (stage: unknown, ids: unknown = [22]) => ({
    action_type: "set_streak",
    new_streak: stage,
    review_ids: ids,
});
const removeBody = (id: unknown = FIRST, reviewId = 22, type = "Vocab") => ({
    action_type: "remove",
    deck_id: null,
    review_ids: [reviewId],
    reviewables: [[type, id]],
});
const addBody = (id: unknown = FIRST, type = "Vocab") => ({
    action_type: "add",
    deck_id: null,
    reviewables: [[type, id]],
});

const answerUrl = (id: number) => `${API}/reviews/${id}/update`;
// Functions, not constants: it.each builds its tables with them.
function passBody() {
    return {
        review_session_id: 7,
        correct: true,
        fsrs_input: null,
        loaded_review_ids: [22, 33],
        deck_id: null,
        only_review: "Vocab",
    };
}
function missBody() {
    return { ...passBody(), correct: false, incorrect_answer: "test" };
}

describe("the write run's guard", () => {
    it.each([
        ["adding the first", addBody(FIRST)],
        ["adding the second", addBody(SECOND)],
        ["removing the first", removeBody(FIRST, 22)],
        ["removing the second", removeBody(SECOND, 33)],
        ["stage 0 of the first", setStreakBody(0)],
        ["stage 12 of the first", setStreakBody(12)],
        ["stage 12 of the second", setStreakBody(12, [33])],
    ])("lets a PATCH through: %s", async (_, body) => {
        await permission();
        send("PATCH", PATCH, JSON.stringify(body));
        expect(fakeFetch).toHaveBeenCalledTimes(1);
    });

    it("lets /user/due through, and six review sessions", async () => {
        await permission();
        send("GET", `${API}/user/due`);
        for (let i = 0; i < 6; i++) send("GET", SESSION);
        await idle();
        expect(fakeFetch).toHaveBeenCalledTimes(7);
        expect(() => send("GET", SESSION)).toThrow("6 review sessions");
        expect(fakeFetch).toHaveBeenCalledTimes(7);
    });

    /** A permission that was told of session 7. */
    async function inSession(): Promise<WriteGuard> {
        const guard = await permission();
        guard.openedSession(7);
        return guard;
    }
    const post = (url: string, body: unknown) =>
        send("POST", url, JSON.stringify(body));

    it.each([
        ["the first correct", 22, passBody()],
        ["the second correct", 33, passBody()],
        ["the first wrong", 22, missBody()],
        ["the second wrong", 33, missBody()],
        ["one loaded review", 22, { ...passBody(), loaded_review_ids: [22] }],
    ])("lets an answer through: %s", async (_, id, body) => {
        await inSession();
        post(answerUrl(id), body);
        expect(fakeFetch).toHaveBeenCalledTimes(1);
    });

    it.each([
        ["an unregistered ID", 99, passBody()],
        [
            "an unregistered one loaded",
            22,
            { ...passBody(), loaded_review_ids: [22, 99] },
        ],
        ["none loaded", 22, { ...passBody(), loaded_review_ids: [] }],
        ["loaded not a list", 22, { ...passBody(), loaded_review_ids: 22 }],
        [
            "a loaded ID as text",
            22,
            { ...passBody(), loaded_review_ids: ["22"] },
        ],
        ["another session", 22, { ...passBody(), review_session_id: 6 }],
        ["a session as text", 22, { ...passBody(), review_session_id: "7" }],
        ["an extra key", 22, { ...passBody(), x: null }],
        ["a missing key", 22, { ...passBody(), deck_id: undefined }],
        ["text on a correct", 22, { ...missBody(), correct: true }],
        ["a miss with no text", 22, { ...passBody(), correct: false }],
        ["a text that isn't one", 22, { ...missBody(), incorrect_answer: 1 }],
        ["correct as text", 22, { ...passBody(), correct: "true" }],
        ["fsrs_input", 22, { ...passBody(), fsrs_input: {} }],
        ["a deck", 22, { ...passBody(), deck_id: 1 }],
        ["grammar", 22, { ...passBody(), only_review: "Grammar" }],
        ["a list as body", 22, [passBody()]],
    ])("refuses an answer with %s", async (_, id, body) => {
        await inSession();
        expect(() => post(answerUrl(id), body)).toThrow("Not allowed: POST");
        expect(fakeFetch).not.toHaveBeenCalled();
    });

    it("refuses an answer before it's told of a session", async () => {
        await permission();
        send("GET", SESSION);
        expect(() => post(answerUrl(22), passBody())).toThrow("newest session");
        expect(() =>
            post(answerUrl(22), { ...passBody(), review_session_id: null }),
        ).toThrow("newest session");
        expect(fakeFetch).toHaveBeenCalledTimes(1);
    });

    it("forgets a session once another is asked for", async () => {
        await inSession();
        send("GET", SESSION);
        expect(() => post(answerUrl(22), passBody())).toThrow("newest session");
        expect(fakeFetch).toHaveBeenCalledTimes(1);
    });

    it("lets twenty-four answers through, and no more", async () => {
        await inSession();
        for (let i = 0; i < 24; i++) post(answerUrl(22), passBody());
        expect(() => post(answerUrl(22), passBody())).toThrow(
            "24 answers were sent",
        );
        await idle();
        expect(fakeFetch).toHaveBeenCalledTimes(24);
    });

    it.each([
        ["POST", `${answerUrl(22)}?x=1`],
        ["POST", `${answerUrl(22)}?`],
        ["POST", `${answerUrl(22)}#x`],
        ["POST", `${answerUrl(22)}/`],
        ["POST", `${API}/reviews/022/update`],
        ["POST", `${API}/reviews/%32%32/update`],
        ["POST", `${API}/decks/../reviews/22/update`],
        ["POST", `${API}/reviews/%2e%2e/reviews/22/update`],
        ["POST", `${API}/ghost_reviews/22/update`],
        ["POST", `${API}/self_study_reviews/22/update`],
        ["POST", `${API}/cram/22/update`],
        ["POST", "https://bunpro.jp/api/frontend/reviews/22/update"],
        ["PATCH", answerUrl(22)],
        ["PUT", answerUrl(22)],
        ["GET", answerUrl(22)],
    ])("refuses the answer as %s %s", async (method, url) => {
        await inSession();
        expect(() => send(method, url, JSON.stringify(passBody()))).toThrow(
            "Not allowed",
        );
        expect(fakeFetch).not.toHaveBeenCalled();
    });

    it("doesn't quote an answer in its errors", async () => {
        await inSession();
        const body = { ...missBody(), only_review: "secret" };
        expect(() => post(answerUrl(22), body)).toThrow(
            /^(?!.*secret).*only_review/,
        );
    });

    it.each([
        ["PATCH", PATCH, JSON.stringify(setStreakBody(1))],
        ["PATCH", PATCH, JSON.stringify(removeBody())],
        ["PATCH", PATCH, JSON.stringify(addBody())],
        ["GET", SESSION, undefined],
        ["GET", `${API}/user/due`, undefined],
        ["POST", answerUrl(22), JSON.stringify(passBody())],
    ])("refuses %s %s without permission", (method, url, body) => {
        expect(() => send(method, url, body)).toThrow("Not allowed");
        expect(fakeFetch).not.toHaveBeenCalled();
    });

    it.each([
        ["an unregistered review ID", setStreakBody(1, [99])],
        ["two IDs, one registered", setStreakBody(1, [22, 99])],
        ["two registered IDs", setStreakBody(1, [22, 33])],
        ["an ID as a string", setStreakBody(1, ["22"])],
        ["an empty list", setStreakBody(1, [])],
        ["an ID not in a list", setStreakBody(1, 22)],
        ["an extra key", { ...setStreakBody(1), deck_id: null }],
        ["a missing key", { action_type: "set_streak", review_ids: [22] }],
        ["stage -1", setStreakBody(-1)],
        ["stage 13", setStreakBody(13)],
        ["stage 1.5", setStreakBody(1.5)],
        ["a stage as a string", setStreakBody("1")],
        ["mark_known", { ...setStreakBody(1), action_type: "mark_known" }],
        ["reset", { action_type: "reset", review_ids: [22] }],
        ["no action_type", { review_ids: [22] }],
        ["the second's ID on the first", removeBody(FIRST, 33)],
        ...[...WHITELIST.map((w) => w.id), UNLISTED].flatMap(
            (id): [string, object][] => [
                [`adding grammar point ${id}`, addBody(id, "GrammarPoint")],
                [
                    `removing grammar point ${id}`,
                    removeBody(id, 22, "GrammarPoint"),
                ],
            ],
        ),
        ["another word", addBody(UNLISTED)],
        ["an ID as text", addBody(String(FIRST))],
        ["a longer pair", { ...addBody(), reviewables: [["Vocab", FIRST, 2]] }],
        [
            "two items",
            {
                ...addBody(),
                reviewables: [
                    ["Vocab", FIRST],
                    ["Vocab", SECOND],
                ],
            },
        ],
        ["a deck", { ...addBody(), deck_id: 1 }],
        ["a removal from a deck", { ...removeBody(), deck_id: 1 }],
        ["review_ids on add", { ...addBody(), review_ids: [22] }],
        ["a list as body", [setStreakBody(1)]],
        ["null", null],
    ])("refuses a PATCH with %s", async (_, body) => {
        await permission();
        expect(() => send("PATCH", PATCH, JSON.stringify(body))).toThrow(
            `Not allowed: PATCH ${PATCH} (`,
        );
        expect(fakeFetch).not.toHaveBeenCalled();
    });

    it.each([undefined, "", "action_type=set_streak"])(
        "refuses a PATCH with the body %j",
        async (body) => {
            await permission();
            expect(() => send("PATCH", PATCH, body)).toThrow("JSON object");
            expect(fakeFetch).not.toHaveBeenCalled();
        },
    );

    it("refuses add for an item with no registered review", () => {
        allowWrites();
        expect(() => send("PATCH", PATCH, JSON.stringify(addBody()))).toThrow(
            "no review is registered",
        );
        expect(fakeFetch).not.toHaveBeenCalled();
    });

    it.each([
        ["PATCH", `${PATCH}?x=1`],
        ["PATCH", `${PATCH}?`],
        ["PATCH", `${API}/decks/../reviews/update_via_action_type`],
        ["PATCH", `${API}/reviews/%2e%2e/reviews/update_via_action_type`],
        ["PATCH", `${API}/user`],
        ["POST", PATCH],
        ["DELETE", PATCH],
        ["GET", `${API}/reviews/quiz_index`],
        ["GET", `${API}/reviews/quiz_index?only_review=Grammar`],
        ["GET", `${SESSION}&x=1`],
        ["GET", `${SESSION}&only_review=Vocab`],
        ["GET", `${API}/decks/x/../../reviews/quiz_index?only_review=Vocab`],
        ["GET", `${API}/reviews/..%2Freviews/quiz_index?only_review=Vocab`],
        ["GET", `${API}/user/due?x=1`],
        ["GET", `${API}/user/queue`],
        ["GET", "https://bunpro.jp/api/frontend/user/due"],
    ])("refuses %s %s", async (method, url) => {
        await permission();
        expect(() => send(method, url, JSON.stringify(addBody()))).toThrow(
            "Not allowed",
        );
        expect(fakeFetch).not.toHaveBeenCalled();
    });

    it("doesn't quote the body in its errors", async () => {
        await permission();
        const body = JSON.stringify({ action_type: "secret", token: "secret" });
        expect(() => send("PATCH", PATCH, body)).toThrow(
            /^(?!.*secret).*another action_type/,
        );
    });

    it("registers only whitelisted items, with their own record", async () => {
        const record = await found(WHITELIST[0]);
        const guard = allowWrites();
        const others = [
            { type: "Vocab", id: UNLISTED },
            { type: "GrammarPoint", id: FIRST },
        ] as const;
        for (const unlisted of others) {
            expect(() => guard.register(unlisted, record)).toThrow(
                "Not registered",
            );
            expect(() =>
                guard.register(WHITELIST[0], {
                    ...record,
                    review: { ...record.review, item: unlisted },
                }),
            ).toThrow("Not registered");
        }
        expect(() =>
            send("PATCH", PATCH, JSON.stringify(setStreakBody(1))),
        ).toThrow("registered review ID");
    });

    it.each<[string, () => void]>([
        ["in reviews", () => (first().removed = false)],
        ["studied", () => (first().studied = 1)],
        ["missed", () => (first().misses = 1)],
    ])("doesn't register a record that's %s", async (_, spoil) => {
        spoil();
        const record = await found(WHITELIST[0]);
        const guard = allowWrites();
        expect(() => guard.register(WHITELIST[0], record)).toThrow(
            "in reviews or has something counted",
        );
        expect(() =>
            send("PATCH", PATCH, JSON.stringify(setStreakBody(1))),
        ).toThrow("registered review ID");
    });
});

/** The write run's steps, in the live file's order. */
async function everything(run: Run): Promise<void> {
    await stages(run);
    expect(await answerCorrectly(run)).toBeNull();
    expect(await answerAfterMisses(run)).toBeNull();
    expect(await answerAfterStageChange(run)).toBeNull();
    expect(await passMovedInSession(run)).toBeNull();
    expect(await passMovedInNewSession(run)).toBeNull();
}

const GIVEN = [...WHITELIST];

describe.each<[string, () => void]>([
    ["as listed", () => undefined],
    ["listed in reverse", () => WHITELIST.reverse()],
    [
        "with a third item",
        () =>
            WHITELIST.push({
                title: "third",
                type: "Vocab",
                id: UNLISTED + 1,
            }),
    ],
])("the whitelist %s", (_, arrange) => {
    beforeEach(() => {
        arrange();
        items = listed();
    });
    afterEach(() => {
        WHITELIST.splice(0, WHITELIST.length, ...GIVEN);
    });

    const expectAsBefore = () => {
        for (const word of items.filter((i) => i.id !== UNLISTED)) {
            expect(word).toMatchObject({ removed: true, studied: 0 });
            expect(word.misses ?? 0).toBe(0);
        }
    };

    describe("the write run", () => {
        it("passes, and leaves the items as they were", async () => {
            const run = await prepare();
            await everything(run);
            await restore(run);

            expectAsBefore();
            expect(sessions()).toHaveLength(6);
            expect(answers()).toHaveLength(24);
            // The first word's copies; the second's go after the reply.
            expect(atOnce).toEqual(["right 22", "wrong 22", "right 22"]);
            const each = (action: string) =>
                Array<string>(WHITELIST.length).fill(action);
            const moves = (count: number) =>
                Array<string>(count).fill("set_streak");
            expect(writes().map((c) => c.action)).toEqual([
                ...each("add"),
                ...moves(14),
                ...each("remove"),

                ...each("add"),
                "right 22",
                "right 22",
                "right 33",
                "right 33",
                ...moves(3),
                ...each("remove"),

                ...each("add"),
                "wrong 22",
                "wrong 22",
                "wrong 33",
                "wrong 33",
                "right 22",
                "right 22",
                "right 33",
                "right 33",
                ...each("remove"),

                // The stage changed in an open session.
                ...each("add"),
                ...moves(4),
                ...moves(4),
                "right 22",
                "wrong 33",
                "right 33",
                ...each("remove"),

                // Moved in the wrap-up, passed in the same session.
                ...each("add"),
                ...moves(4),
                "wrong 22",
                "wrong 33",
                ...moves(3),
                "right 22",
                "right 33",
                ...each("remove"),

                // The same, passed in a new session.
                ...each("add"),
                ...moves(4),
                "wrong 22",
                "wrong 33",
                "wrong 33",
                ...moves(3),
                "right 22",
                "right 33",
                ...each("remove"),
            ]);
            for (const { title } of WHITELIST)
                expect(printed()).toContain(
                    `${title} as it was: removed from reviews`,
                );
            expect(printed()).toContain("Close all Bunpro tabs");
        });

        it.each([
            [
                "adding the second fails",
                (c: Call) =>
                    c.action === "add" && writes().length === 2 ? "fail" : null,
            ],
            [
                "opening the session fails",
                once((c) => c.path === "/reviews/quiz_index", "fail"),
            ],
            [
                "a stage fails halfway up",
                (c: Call) =>
                    c.action === "set_streak" && writes().length === 9
                        ? "fail"
                        : null,
            ],
            [
                "remove applies but its reply is lost",
                once((c) => c.action === "remove", "lose"),
            ],
            [
                "a stage change applies but its reply is lost",
                once((c) => c.action === "set_streak", "lose"),
            ],
            [
                "a move of an answered word fails",
                once(
                    (c) => c.action === "set_streak" && answers().length > 0,
                    "fail",
                ),
            ],
            [
                "the second session fails",
                once(
                    (c) =>
                        c.path === "/reviews/quiz_index" &&
                        sessions().length === 2,
                    "fail",
                ),
            ],
            ["an answer fails", once((c) => c.action === "right 22", "fail")],
            [
                "an answer applies but its reply is lost",
                once((c) => c.action === "right 33", "lose"),
            ],
            [
                "a miss is left without its wrap-up",
                once((c) => c.action === "wrong 33", "fail"),
            ],
        ] as const)("restores the items when %s", async (_, faulty) => {
            const run = await prepare();
            fault = faulty;
            await expect(everything(run)).rejects.toThrow();
            await restore(run);
            expectAsBefore();
        });

        const resends = () =>
            printed()
                .split("\n")
                .filter((line) => line.includes(" again in "));

        it.each([
            ["a read", (c: Call) => c.path === "/user/due", "GET /user/due"],
            [
                "a PATCH",
                (c: Call) => c.action === "set_streak",
                "PATCH /reviews/update_via_action_type",
            ],
            [
                "a single answer",
                (c: Call) => c.action === "right 33",
                "POST /reviews/33/update",
            ],
        ])("waits out a 429 on %s", async (_, matches, route) => {
            const run = await prepare();
            fault = once(matches, "limit");
            await everything(run);
            await restore(run);

            expectAsBefore();
            const at = calls.findIndex(matches);
            const [refused, again] = calls.slice(at, at + 2);
            expect(again).toEqual({
                ...refused,
                at: (refused?.at ?? 0) + 60_000,
            });
            expect(resends()).toEqual([
                `429, too many requests: ${route} again in 60 s`,
            ]);
        });

        it.each([0, 1])(
            "doesn't send a pair again after a 429 on copy %i",
            async (copy) => {
                const run = await prepare();
                let seen = 0;
                fault = (c) =>
                    c.action === "right 22" && seen++ === copy ? "limit" : null;
                await expect(answerCorrectly(run)).rejects.toThrow(
                    "responded 429",
                );
                expect(answers()).toHaveLength(2);
                expect(resends()).toEqual([]);
                await restore(run);
                expectAsBefore();
            },
        );

        it.each([502, 503, 504] as const)(
            "waits out a %i on a read",
            async (status) => {
                const run = await prepare();
                const matches = (c: Call) =>
                    c.path === "/user_stats/review_queue";
                fault = once(matches, status);
                await everything(run);
                await restore(run);

                expectAsBefore();
                const at = calls.findIndex(matches);
                const [refused, again] = calls.slice(at, at + 2);
                expect(again).toEqual({
                    ...refused,
                    at: (refused?.at ?? 0) + 10_000,
                });
                expect(resends()).toEqual([
                    `${status}, Bunpro unavailable: GET /user_stats/review_queue again in 10 s`,
                ]);
            },
        );

        it.each([
            ["a PATCH", (c: Call) => c.action === "set_streak"],
            ["an answer", (c: Call) => c.action === "right 33"],
            [
                "a session's opening",
                (c: Call) => c.path === "/reviews/quiz_index",
            ],
        ])("doesn't send %s again after a 503", async (_, matches) => {
            const run = await prepare();
            fault = once(matches, 503);
            await expect(answerCorrectly(run)).rejects.toThrow("responded 503");
            expect(calls.filter(matches)).toHaveLength(1);
            expect(resends()).toEqual([]);
            await restore(run);
            expectAsBefore();
        });

        it("restores after a 429 that lasts into the restore", async () => {
            const run = await prepare();
            // Both history reads give up (4 sends each), then the restore's
            // first read has to wait twice.
            let left = 10;
            fault = (c) =>
                (left < 10 || c.path.startsWith("/summary/")) && left-- > 0
                    ? "limit"
                    : null;
            await expect(answerCorrectly(run)).rejects.toThrow("responded 429");
            await restore(run);

            expect(left).toBeLessThanOrEqual(0);
            expect(resends()).toHaveLength(8);
            expect(answers()).toEqual([]);
            expectAsBefore();
        });
    });

    describe("the write run's restore", () => {
        async function changed(): Promise<Run> {
            const run = await prepare();
            for (const target of run.targets) run.changed.add(target);
            return run;
        }
        const inReviews = { removed: false, streak: 3, next: NOW + DAY };

        it("leaves items that are as before alone", async () => {
            await restore(await changed());
            expect(writes()).toEqual([]);
        });

        it("leaves items it didn't change alone", async () => {
            const run = await prepare();
            Object.assign(first(), inReviews);
            await restore(run);
            expect(writes()).toEqual([]);
        });

        it("waits out a 503 on its first read", async () => {
            const run = await changed();
            Object.assign(first(), inReviews);
            fault = once((c) => c.path === "/reviews/hydrate_reviewables", 503);
            await restore(run);
            expectAsBefore();
        });

        it("removes words left in reviews", async () => {
            const run = await changed();
            for (const word of items) Object.assign(word, inReviews);
            await restore(run);
            expectAsBefore();
            expect(writes().map((c) => c.action)).toEqual(
                items.map(() => "remove"),
            );
        });

        it("reports an item it can't read, and restores the others", async () => {
            const run = await changed();
            Object.assign(second(), inReviews);
            let reads = 0;
            // The first word comes first: both of its reads fail.
            fault = (c) =>
                c.path === "/reviews/hydrate_reviewables" && ++reads <= 2
                    ? "fail"
                    : null;
            await expect(restore(run)).rejects.toThrow(
                `${WHITELIST[0].title} was removed from reviews; it couldn't be read`,
            );
            expect(second().removed).toBe(true);
        });

        it("reports a word that stays in reviews", async () => {
            const run = await changed();
            Object.assign(first(), inReviews);
            Object.assign(second(), inReviews);
            fault = once((c) => c.action === "remove", "fail");
            await expect(restore(run)).rejects.toThrow(
                new RegExp(
                    `${WHITELIST[0].title} was removed from reviews; now stage 3 \\(Bunpro .* responded 500\\)`,
                ),
            );
            expect(second().removed).toBe(true);
        });

        it("says nothing is wrong if only a write's reply was lost", async () => {
            const run = await changed();
            Object.assign(first(), inReviews);
            fault = once((c) => c.method === "PATCH", "lose");
            await restore(run);
            expectAsBefore();
        });
    });
});

describe("the write run's answers", () => {
    const scenarios = [
        ["correct", answerCorrectly, 0],
        ["after misses", answerAfterMisses, 0],
        // These put both words at stage 5 before the session.
        ["after a stage change", answerAfterStageChange, 4],
        ["moved in wrap-up", passMovedInSession, 4],
        ["moved, new session", passMovedInNewSession, 4],
    ] as const;
    it("sends what Bunpro's page does", async () => {
        const run = await prepare();
        await answerAfterMisses(run);
        const bodies = fakeFetch.mock.calls
            .filter(([url]) => url.pathname.endsWith("/update"))
            .map(([, { body }]): unknown =>
                typeof body === "string" ? JSON.parse(body) : body,
            );
        expect(bodies[0]).toEqual({ ...missBody(), review_session_id: 1 });
        expect(bodies.at(-1)).toEqual({ ...passBody(), review_session_id: 1 });
    });

    it.each([
        ["a correct answer twice at once", "correct at once", answerCorrectly],
        ["a correct answer twice, later", "correct later", answerCorrectly],
        ["a pass twice at once", "pass at once", answerAfterMisses],
        ["a pass twice, later", "pass later", answerAfterMisses],
        ["a second history entry", "history", answerCorrectly],
        ["a second entry for a pass", "history", answerAfterMisses],
        ["a miss in history", "a miss in history", answerAfterMisses],
        ["a stage up on a miss", "a miss raises the stage", answerAfterMisses],
        ["no stage up on a correct answer", "no raise", answerCorrectly],
        ["no next review", "no next review", answerCorrectly],
        [
            "a later copy as a change",
            "a copy moves the next review",
            answerCorrectly,
        ],
        [
            "a later copy of a pass as a change",
            "a copy moves the next review",
            answerAfterMisses,
        ],
        ["a count lost on a raise", "a raise loses the count", answerCorrectly],
        [
            "a count lost on a lowering",
            "a lowering loses the count",
            answerCorrectly,
        ],
        [
            "startedAt changed by a move",
            "a move changes startedAt",
            answerCorrectly,
        ],
        [
            "accuracy changed by a move",
            "a move changes accuracy",
            answerCorrectly,
        ],
        [
            "a lowered answered word not due",
            "a lowering isn't due",
            answerCorrectly,
        ],
        ["a lowered word not due", "a lowering isn't due", stages],
    ] as const)("fails if Bunpro shows %s", async (_, wrong, scenario) => {
        const run = await prepare();
        miscount = wrong;
        await expect(scenario(run)).rejects.toThrow("expected");
    });

    it.each([1, 2])(
        "takes %i pending misses from a miss sent twice at once",
        async (count) => {
            const run = await prepare();
            missesAtOnce = count;
            expect(await answerAfterMisses(run)).toBeNull();
            expect(printed()).toContain(
                `first word, miss sent twice at once: stage 0, due, pendingMisses ${count}, timesStudied 0, accuracy 100`,
            );
        },
    );

    it.each([0, 3])(
        "fails on %i pending misses from a miss sent twice at once",
        async (count) => {
            const run = await prepare();
            missesAtOnce = count;
            await expect(answerAfterMisses(run)).rejects.toThrow("expected");
        },
    );

    it("passes nothing once a miss is in the history", async () => {
        const run = await prepare();
        miscount = "a miss in history";
        await expect(answerAfterMisses(run)).rejects.toThrow("expected");
        const sent = answers().map((c) => c.action);
        expect(sent).not.toContain("right 22");
        expect(sent).not.toContain("right 33");
    });

    it.each(scenarios)(
        "isn't misled by an earlier entry leaving the history (%s)",
        async (_, scenario) => {
            const run = await prepare();
            history.push({
                reviewId: 22,
                correct: true,
                session: 0,
                hour: NOW - DAY,
            });
            fault = (c) => {
                // It was in the last 24 hours when the scenario started.
                if (c.path.endsWith("/update"))
                    history = history.filter((h) => h.session !== 0);
                return null;
            };
            expect(await scenario(run)).toBeNull();
        },
    );

    it.each(scenarios)(
        "changes nothing if blocked before adding (%s)",
        async (_, scenario) => {
            const run = await prepare();
            items.push(other());
            expect(await scenario(run)).toBe(
                "1 due vocab reviews aren't whitelisted",
            );
            expect(writes()).toEqual([]);
            expect(sessions()).toEqual([]);
        },
    );

    it.each(scenarios)(
        "removes the words if blocked after adding (%s)",
        async (_, scenario, moves) => {
            const run = await prepare();
            fault = (c) => {
                if (c.action === "add" && !items.some((i) => i.id === UNLISTED))
                    items.push(other());
                return null;
            };
            expect(await scenario(run)).toBe(
                "1 due vocab reviews aren't whitelisted",
            );
            expect(writes().map((c) => c.action)).toEqual([
                "add",
                "add",
                ...Array<string>(moves).fill("set_streak"),
                "remove",
                "remove",
            ]);
            expect(sessions()).toEqual([]);
        },
    );

    it.each(scenarios)(
        "answers nothing if the session holds another item (%s)",
        async (_, scenario) => {
            const run = await prepare();
            // It comes due between the last check and the session's start.
            fault = (c) => {
                if (c.path === "/reviews/quiz_index") items.push(other());
                return null;
            };
            await expect(scenario(run)).rejects.toMatchObject({
                actual: ["1 entries aren't the expected items"],
            });
            expect(answers()).toEqual([]);
        },
    );

    it("takes the stages while sessions are blocked, and no more", async () => {
        const run = await prepare();
        items.push(other());
        await stages(run);
        const sent = writes().length;
        for (const [, scenario] of scenarios)
            expect(await scenario(run)).not.toBeNull();
        expect(writes()).toHaveLength(sent);
        expect(sessions()).toEqual([]);
    });

    it.each([
        ["studied", { studied: 1 }, "1 times studied and 0 pending misses"],
        ["missed", { misses: 2 }, "0 times studied and 2 pending misses"],
    ])(
        "reports a word still %s after its removal",
        async (_, left, message) => {
            const run = await prepare();
            survives = left;
            const report = `${WHITELIST[0].title} still has ${message}: reset it on Bunpro by hand`;
            await expect(answerCorrectly(run)).rejects.toThrow(report);
            await expect(restore(run)).rejects.toThrow(`Not restored`);
            await expect(restore(run)).rejects.toThrow(report);
        },
    );
});

describe("the write run's stage changes in a session", () => {
    const moving = [
        ["in the same session", passMovedInSession],
        ["in a new session", passMovedInNewSession],
    ] as const;
    const lines = () => printed().split("\n");
    const expectRemoved = () => {
        for (const word of [first(), second()])
            expect(word).toMatchObject({ removed: true, studied: 0 });
    };
    const state = (
        stage: number,
        due: "due" | "not due",
        pending: number,
        studied: number,
        accuracy: number,
    ) =>
        `stage ${stage}, ${due}, pendingMisses ${pending}, timesStudied ${studied}, accuracy ${accuracy}`;

    it("prints the stages Bunpro counts from", async () => {
        expect(await answerAfterStageChange(await prepare())).toBeNull();
        expect(lines()).toEqual(
            expect.arrayContaining([
                `first word, correct answer (expected stage 8 if counted from the set stage, 6 if from the session's): ${state(8, "not due", 0, 1, 100)}`,
                `second word, miss: ${state(6, "due", 1, 0, 100)}`,
                `second word, pass: ${state(6, "not due", 0, 1, 0)}`,
            ]),
        );
        expectRemoved();
    });

    it.each(moving)(
        "prints a counted pass and where the words are (%s)",
        async (where, scenario) => {
            // The new session's scenario misses the second word twice.
            const misses = where === "in a new session" ? 2 : 1;
            expect(await scenario(await prepare())).toBeNull();
            expect(lines()).toEqual(
                expect.arrayContaining([
                    `first word, miss: ${state(4, "due", 1, 0, 100)}`,
                    `first word, raised to 8: ${state(8, "not due", 1, 0, 100)}`,
                    `second word, set to 8, then 7: ${state(7, "due", misses, 0, 100)}`,
                    `first word, after the pass: ${state(8, "not due", 0, 1, 0)}`,
                    "first word, new history entries: not correct",
                    "second word, new history entries: not correct",
                ]),
            );
            const inNew = [
                "first word, in the new session: pending_wrapup",
                "second word, in the new session: pending_wrapup",
                "new session: total_pending_attempt_count 0, total_pending_wrapup_count 2",
            ];
            if (where === "in a new session")
                expect(lines()).toEqual(expect.arrayContaining(inNew));
            else expect(printed()).not.toContain("new session");
            expectRemoved();
        },
    );

    it.each(moving)(
        "prints a pass after the misses were cleared (%s)",
        async (_, scenario) => {
            wrapupMove.clearsMisses = true;
            expect(await scenario(await prepare())).toBeNull();
            expect(lines()).toEqual(
                expect.arrayContaining([
                    `first word, raised to 8: ${state(8, "not due", 0, 0, 100)}`,
                    "first word, new history entries: correct",
                ]),
            );
            expectRemoved();
        },
    );

    it.each(moving)(
        "goes on after a refused pass (%s)",
        async (where, scenario) => {
            const misses = where === "in a new session" ? 2 : 1;
            wrapupMove.pass = "refused";
            expect(await scenario(await prepare())).toBeNull();
            expect(lines()).toEqual(
                expect.arrayContaining([
                    "first word, pass: refused with 422",
                    "second word, pass: refused with 422",
                    `second word, after the pass: ${state(7, "due", misses, 0, 100)}`,
                    "second word, new history entries: none",
                ]),
            );
            expect(printed()).not.toContain("not counted");
            expectRemoved();
        },
    );

    it.each(moving)(
        "says that an accepted pass wasn't counted (%s)",
        async (_, scenario) => {
            wrapupMove.pass = "not counted";
            expect(await scenario(await prepare())).toBeNull();
            expect(lines()).toEqual(
                expect.arrayContaining([
                    "first word, pass: accepted, but not counted",
                    "second word, pass: accepted, but not counted",
                    "first word, new history entries: none",
                ]),
            );
            expectRemoved();
        },
    );

    it.each([
        [
            "pending_attempt",
            "pending_attempt",
            "total_pending_attempt_count 2, total_pending_wrapup_count 0",
        ],
        [
            "neither",
            "neither list",
            "total_pending_attempt_count 0, total_pending_wrapup_count 0",
        ],
    ] as const)(
        "prints moved words in %s in a new session",
        async (list, shown, totals) => {
            wrapupMove.list = list;
            expect(await passMovedInNewSession(await prepare())).toBeNull();
            expect(lines()).toEqual(
                expect.arrayContaining([
                    `first word, in the new session: ${shown}`,
                    `second word, in the new session: ${shown}`,
                    `new session: ${totals}`,
                ]),
            );
            expect(answers()).toHaveLength(5);
        },
    );

    it("prints why a new session is blocked, and ends normally", async () => {
        const run = await prepare();
        fault = (c) => {
            if (c.action === "set_streak" && answers().length > 0)
                if (!items.some((i) => i.id === UNLISTED)) items.push(other());
            return null;
        };
        expect(await passMovedInNewSession(run)).toBeNull();
        expect(lines()).toContain(
            "new session: blocked, 1 due vocab reviews aren't whitelisted",
        );
        expect(sessions()).toHaveLength(1);
        expect(answers()).toHaveLength(3);
        expectRemoved();
    });

    it("sends nothing to a new session with another item", async () => {
        const run = await prepare();
        fault = (c) => {
            if (c.path === "/reviews/quiz_index" && sessions().length === 2)
                items.push(other());
            return null;
        };
        await expect(passMovedInNewSession(run)).rejects.toMatchObject({
            actual: ["1 entries aren't the expected items"],
        });
        // The misses of the first session.
        expect(answers()).toHaveLength(3);
    });

    it.each([
        ["a second count", "an answer counted as two"],
        ["a second history entry", "an answer twice in history"],
        ["a miss in history", "a miss in history"],
        ["a miss that counts", "a miss counts"],
        ["a miss pending twice", "a miss pending twice"],
        ["a lowered word not due", "a lowering isn't due"],
    ] as const)(
        "fails on %s after a stage change in the session",
        async (_, wrong) => {
            const run = await prepare();
            miscount = wrong;
            await expect(answerAfterStageChange(run)).rejects.toThrow(
                "expected",
            );
        },
    );

    it.each(
        moving.flatMap(([where, scenario]) =>
            (
                [
                    "a miss counts",
                    "a miss pending twice",
                    "a lowering isn't due",
                ] as const
            ).map((wrong) => [wrong, where, scenario] as const),
        ),
    )("fails on %s before a pass %s", async (wrong, _, scenario) => {
        const run = await prepare();
        miscount = wrong;
        await expect(scenario(run)).rejects.toThrow("expected");
    });

    it.each(moving)(
        "stops at a pass with no reply (%s)",
        async (_, scenario) => {
            for (const how of ["lose", "stall"] as const) {
                const run = await prepare();
                const faulty = once((c) => c.action === "right 22", "lose");
                fault = (c) => (faulty(c) ? how : null);
                await expect(scenario(run)).rejects.toThrow(
                    how === "lose" ? "Can't reach" : "timed out",
                );
                await restore(run);
                expectRemoved();
            }
        },
    );

    it.each(moving)(
        "stops at a pass the guard refuses (%s)",
        async (_, scenario) => {
            const run = await prepare();
            const refusal = run.guard.refusal;
            vi.spyOn(run.guard, "refusal").mockImplementation(
                (method, url, body) =>
                    body?.includes('"correct":true')
                        ? "no more answers"
                        : refusal(method, url, body),
            );
            await expect(scenario(run)).rejects.toThrow("no more answers");
            await restore(run);
            expectRemoved();
        },
    );

    it.each([
        [
            "a stage before the session fails",
            answerAfterStageChange,
            once((c) => c.action === "set_streak", "fail"),
        ],
        [
            "a stage change in the session fails",
            answerAfterStageChange,
            once(
                (c) => c.action === "set_streak" && sessions().length > 0,
                "fail",
            ),
        ],
        [
            "a stage change in the wrap-up fails",
            passMovedInSession,
            once(
                (c) => c.action === "set_streak" && answers().length > 0,
                "fail",
            ),
        ],
        [
            "a miss fails",
            passMovedInSession,
            once((c) => c.action === "wrong 33", "fail"),
        ],
        [
            "the new session fails",
            passMovedInNewSession,
            once(
                (c) =>
                    c.path === "/reviews/quiz_index" && sessions().length === 2,
                "fail",
            ),
        ],
    ])("restores the items when %s", async (_, scenario, faulty) => {
        const run = await prepare();
        fault = faulty;
        await expect(scenario(run)).rejects.toThrow("responded 500");
        await restore(run);
        expectRemoved();
    });
});

describe("the write run's preconditions and dates", () => {
    describe.each([
        ["the first", 0, first],
        ["the second", 1, second],
    ])("on %s item", (_, position, word) => {
        it.each<[string, () => void]>([
            ["no record", () => items.splice(position, 1)],
            ["it in reviews", () => (word().removed = false)],
            ["reviews counted", () => (word().studied = 1)],
            ["it on FSRS", () => (word().fsrs = true)],
            ["it in wrap-up", () => (word().misses = 1)],
        ])("changes nothing with %s", async (__, spoil) => {
            spoil();
            await expect(prepare()).rejects.toThrow("Nothing was changed");
            expect(writes()).toEqual([]);
            expect(() =>
                send("PATCH", PATCH, JSON.stringify(addBody())),
            ).toThrow("Not allowed");
        });
    });

    it("says to remove a word a killed run left in reviews", async () => {
        first().removed = false;
        await expect(prepare()).rejects.toThrow("on Bunpro by hand");
    });

    it.each([
        ["too late, going up", 8, 27, stages],
        ["too early, going up", 8, 20, stages],
        // 4 h for 8: only the script's prediction rules it out.
        ["before the script's prediction", 2, 1 / 6, stages],
        ["too late, on an answered word", 2, 27, answerCorrectly],
    ])("fails on a raise dated %s", async (_, stage, wrong, scenario) => {
        const run = await prepare();
        days[stage] = wrong;
        await expect(scenario(run)).rejects.toThrow("expected");
    });

    it("checks only that a raise to Master is in the future", async () => {
        const run = await prepare();
        days[12] = 1;
        await stages(run);
    });
});

describe("the write run's pace", () => {
    /** How long after the one before it each call arrived. */
    const gaps = (of: Call[]) =>
        of.slice(1).map((c, i) => c.at - (of[i]?.at ?? 0));

    it("starts requests a second apart, except each pair", async () => {
        const run = await prepare();
        const unpaced = calls.length;
        await everything(run);
        await restore(run);

        const paced = calls.slice(unpaced);
        const between = gaps(paced);
        const pairs = between.flatMap((gap, i) => (gap === 0 ? [i] : []));
        expect(pairs.map((i) => paced[i + 1]?.action)).toEqual([
            "right 22",
            "wrong 22",
            "right 22",
        ]);
        for (const i of pairs) {
            expect(paced[i]?.action).toBe(paced[i + 1]?.action);
            expect(between[i + 1]).toBe(2000);
        }
        expect(between.filter((gap) => gap !== 0 && gap < 1000)).toEqual([]);
    });

    it("spaces requests made in parallel, in their order", async () => {
        allowWrites();
        // When each request's own timeout starts.
        const timed: number[] = [];
        const timeout = AbortSignal.timeout.bind(AbortSignal);
        vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
            timed.push(Date.now());
            return timeout(ms);
        });
        const paths = ["/user/due", "/user", "/user_stats/review_queue"];
        await Promise.all(paths.map((path) => bunproRequest("GET", path)));
        expect(calls.map((c) => c.path)).toEqual(paths);
        expect(gaps(calls)).toEqual([1000, 1000]);
        expect(timed).toEqual(calls.map((c) => c.at));
    });

    it("neither paces nor retries without permission", async () => {
        fault = () => "limit";
        const sent = ["/user", "/user"].map((path) =>
            bunproRequest("GET", path),
        );
        expect(calls).toHaveLength(2);
        for (const reply of sent)
            await expect(reply).rejects.toThrow("responded 429");
        expect(calls).toHaveLength(2);
        expect(gaps(calls)).toEqual([0]);
        expect(log).not.toHaveBeenCalled();
    });

    it("sends nothing else while it waits", async () => {
        await permission();
        calls = [];
        fault = once((c) => c.path === "/user/due", "limit");
        let other: Promise<unknown> | undefined;
        duringWait = (ms) => {
            if (ms === 60_000) other = bunproRequest("GET", "/user");
        };
        await bunproRequest("GET", "/user/due");
        await other;
        expect(calls.map((c) => c.path)).toEqual([
            "/user/due",
            "/user/due",
            "/user",
        ]);
        expect(gaps(calls)).toEqual([60_000, 1000]);
    });

    it("passes a 429 on after three retries", async () => {
        allowWrites();
        fault = () => "limit";
        await expect(bunproRequest("GET", "/user/due")).rejects.toThrow(
            "responded 429",
        );
        expect(gaps(calls)).toEqual([60_000, 60_000, 60_000]);
        expect(log).toHaveBeenCalledTimes(3);
    });

    it("passes a 503 on after three retries", async () => {
        allowWrites();
        fault = () => 503;
        await expect(bunproRequest("GET", "/user")).rejects.toThrow(
            "responded 503",
        );
        expect(gaps(calls)).toEqual([10_000, 10_000, 10_000]);
        expect(log).toHaveBeenCalledTimes(3);
    });

    it.each([
        ["a 500", "fail", "responded 500"],
        ["a timeout", "stall", "timed out"],
        ["a network error", "lose", "Can't reach"],
    ] as const)("sends a write once after %s", async (_, how, message) => {
        await permission();
        // There's a review to set the stage of.
        first().removed = false;
        calls = [];
        fault = () => how;
        await expect(
            bunproRequest(
                "PATCH",
                "/reviews/update_via_action_type",
                setStreakBody(1),
            ),
        ).rejects.toThrow(message);
        await idle();
        expect(calls).toHaveLength(1);
        expect(log).not.toHaveBeenCalled();
    });

    it("goes back to pacing after a throw inside together", async () => {
        allowWrites();
        expect(() =>
            together(() => {
                throw new Error("boom");
            }),
        ).toThrow("boom");
        send("GET", `${API}/user/due`);
        send("GET", `${API}/user/due`);
        await idle();
        expect(gaps(calls)).toEqual([1000]);
    });
});

describe("the decision to open a review session", () => {
    const entry = (type: string, id: number, nextReview: number) => ({
        type,
        id,
        nextReview,
    });
    const due = entry("Vocab", FIRST, NOW);
    const later = entry("Vocab", UNLISTED, NOW + 1);
    const grammar = entry("GrammarPoint", UNLISTED, NOW - 1);

    it("opens it when only whitelisted vocab is due", () => {
        expect(sessionBlocker([grammar, due, later], 1, NOW)).toBeNull();
    });

    it.each([
        [
            "another due review",
            [due, entry("Vocab", UNLISTED, NOW)],
            2,
            "1 due vocab reviews aren't whitelisted",
        ],
        [
            "an unreadable time",
            [entry("Vocab", UNLISTED, NaN)],
            1,
            "1 due vocab reviews aren't whitelisted",
        ],
        [
            "more due than queued",
            [due],
            2,
            "/user/due counts 2 due vocab, the queue 1",
        ],
        ["no total", [due], undefined, "/user/due has no total_due_vocab"],
        ["a total as text", [due], "1", "/user/due has no total_due_vocab"],
    ])("doesn't with %s", (_, entries, total, reason) => {
        expect(sessionBlocker(entries, total, NOW)).toBe(reason);
    });

    it("finds the total wherever /user/due nests it", () => {
        expect(totalDueVocab({ a: { b: { total_due_vocab: 3 } } })).toBe(3);
        expect(totalDueVocab({})).toBeUndefined();
    });

    it("sends no quiz_index when it's blocked", async () => {
        await prepare();
        items.push(other());
        expect(await reviewSession()).toEqual({
            blocked: "1 due vocab reviews aren't whitelisted",
        });
        expect(sessions()).toEqual([]);
    });
});

describe("the check of a session's start", () => {
    const entry = (type: string, id: number) => ({
        data: record({ ...review(type, id, 11, 1), next: NOW }),
    });
    const good = {
        review_session_id: 1,
        pending_wrapup: [entry("Vocab", FIRST)],
        pending_attempt: WHITELIST.slice(1).map((w) => entry("Vocab", w.id)),
        total_pending_attempt_count: 1,
        total_pending_wrapup_count: 1,
    };

    it("finds nothing wrong with a good reply", () => {
        expect(sessionProblems(good)).toEqual([]);
    });

    it.each(Object.keys(good))("names %s when it's gone", (key) => {
        const reply = { ...good, [key]: undefined };
        expect(sessionProblems(reply).join()).toContain(key);
    });

    it("notices each word missing", () => {
        const reply = { ...good, pending_attempt: [], pending_wrapup: [] };
        expect(sessionProblems(reply)).toEqual(
            WHITELIST.map((w) => `${w.title} isn't in either list`),
        );
    });

    it("counts other items, and names unreadable entries by place", () => {
        const reply = {
            ...good,
            pending_wrapup: [
                entry("Vocab", FIRST),
                entry("GrammarPoint", FIRST),
                {},
            ],
        };
        expect(sessionProblems(reply)).toEqual([
            "entry 3: not a review record",
            "2 entries aren't the expected items",
        ]);
    });
});
