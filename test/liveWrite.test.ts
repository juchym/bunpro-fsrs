/**
 * `pnpm test:bunpro:write` without the network: its guard, its checks and the
 * whole run against a small in-memory Bunpro under a stubbed `fetch`. The
 * script's requests go through the live run's `$`, guard and all.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fetchRecordsFor, type ReviewFound } from "@/bunpro/items";

import { sessionProblems, totalDueVocab } from "./live/checks";
import { allowWrites, forbidWrites, GM_xmlhttpRequest } from "./live/gm";
import type { WriteGuard } from "./live/guard";
import {
    add,
    climb,
    lower,
    prepare,
    raise,
    remove,
    restore,
    reviewSession,
    type Run,
    sessionBlocker,
} from "./live/scenarios";
import { DESU, GINKOU, WO } from "./live/whitelist";

vi.mock("$", () => import("./live/gm"));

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
}

interface Call {
    method: string;
    path: string;
    action: unknown;
    stage: unknown;
}

/** "fail": a 500, nothing done. "lose": done, but no reply arrives. */
type Fault = (call: Call) => "fail" | "lose" | null;

let items: Item[];
/** How many days ahead the fake dates a raise to each stage. */
let days: number[];
let calls: Call[];
let fault: Fault;

const item = (id: number): Item => {
    const found = items.find((i) => i.id === id);
    if (!found) throw new Error(`no item ${id}`);
    return found;
};
const ginkou = () => item(1030);
const desu = () => item(71552);
const wo = () => item(103062);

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
    if (path === "/reviews/quiz_index")
        return {
            review_session_id: 1,
            pending_wrapup: [],
            pending_attempt: dueVocab().map((i) => ({ data: record(i) })),
            total_pending_attempt_count: dueVocab().length,
            total_pending_wrapup_count: 0,
        };
    if (path === "/reviews/update_via_action_type") return change(field);
    throw new Error(`no fake for ${path}`);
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
        const stage = Number(field("new_streak"));
        const raised = stage > target.streak;
        const at = Date.now() + (days[stage] ?? 0) * DAY;
        target.next = raised ? at - (at % HOUR) : Date.now() - 1000;
        target.streak = stage;
    } else {
        target.removed = action === "remove";
        target.streak = 0;
        target.next = action === "remove" ? null : Date.now();
        target.started = new Date().toISOString();
    }
    return { data: [record(target)] };
}

const fakeFetch = vi.fn((url: URL, init: RequestInit): Promise<Response> => {
    const path = url.pathname.replace("/api/frontend", "");
    const field = fields(init.body);
    const call = {
        method: init.method ?? "",
        path,
        action: field("action_type"),
        stage: field("new_streak"),
    };
    calls.push(call);
    const faulty = fault(call);
    if (faulty === "fail")
        return Promise.resolve(new Response(null, { status: 500 }));
    const reply = answer(path, field);
    return faulty === "lose"
        ? Promise.reject(new TypeError("fetch failed"))
        : Promise.resolve(new Response(JSON.stringify(reply)));
});

const writes = () => calls.filter((c) => c.method === "PATCH");
const sessions = () => calls.filter((c) => c.path === "/reviews/quiz_index");

/** True the first time the call matches. */
const once = (matches: (call: Call) => boolean, how: "fail" | "lose") => {
    let used = false;
    return (call: Call) => {
        if (used || !matches(call)) return null;
        used = true;
        return how;
    };
};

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

/** A word added once and removed with no review done. */
const removed = (id: number, reviewId: number): Item => ({
    ...review("Vocab", id, reviewId, 0),
    next: null,
    removed: true,
    studied: 0,
    accuracy: null,
});

const log = vi.fn<(line: string) => void>();
const printed = () => log.mock.calls.map(([line]) => line).join("\n");

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    items = [
        review("Vocab", 1030, 11, 8),
        removed(71552, 22),
        removed(103062, 33),
    ];
    days = [...DAYS];
    calls = [];
    fault = () => null;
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

const found = async (of: typeof GINKOU): Promise<ReviewFound> => {
    const [first] = await fetchRecordsFor([of]);
    if (!first) throw new Error("no record");
    return first;
};

/** A permission with all three items registered. */
async function permission(): Promise<WriteGuard> {
    const records = [await found(GINKOU), await found(DESU), await found(WO)];
    const guard = allowWrites();
    for (const r of records) guard.register(r.review.item, r);
    fakeFetch.mockClear();
    return guard;
}

const setStreakBody = (stage: unknown, ids: unknown = [11]) => ({
    action_type: "set_streak",
    new_streak: stage,
    review_ids: ids,
});
const removeBody = (id: unknown = 71552, reviewId = 22, type = "Vocab") => ({
    action_type: "remove",
    deck_id: null,
    review_ids: [reviewId],
    reviewables: [[type, id]],
});
const addBody = (id: unknown = 71552, type = "Vocab") => ({
    action_type: "add",
    deck_id: null,
    reviewables: [[type, id]],
});

describe("the write run's guard", () => {
    it.each([
        ["lowering 銀行", setStreakBody(1)],
        ["keeping 銀行's stage", setStreakBody(8)],
        ["adding です", addBody(71552)],
        ["adding を", addBody(103062)],
        ["removing です", removeBody(71552, 22)],
        ["removing を", removeBody(103062, 33)],
        ["stage 1 of です", setStreakBody(1, [22])],
        ["stage 12 of です", setStreakBody(12, [22])],
        ["stage 12 of を", setStreakBody(12, [33])],
    ])("lets a PATCH through: %s", async (_, body) => {
        await permission();
        send("PATCH", PATCH, JSON.stringify(body));
        expect(fakeFetch).toHaveBeenCalledTimes(1);
    });

    it("lets 銀行 up to 12, and no higher, if it started there", async () => {
        ginkou().streak = 12;
        await permission();
        send("PATCH", PATCH, JSON.stringify(setStreakBody(12)));
        expect(() =>
            send("PATCH", PATCH, JSON.stringify(setStreakBody(13))),
        ).toThrow("1..12");
        expect(fakeFetch).toHaveBeenCalledTimes(1);
    });

    it("lets /user/due through, and one review session", async () => {
        await permission();
        send("GET", `${API}/user/due`);
        send("GET", SESSION);
        expect(fakeFetch).toHaveBeenCalledTimes(2);
        expect(() => send("GET", SESSION)).toThrow("one review session");
        expect(fakeFetch).toHaveBeenCalledTimes(2);
    });

    it.each([
        ["PATCH", PATCH, JSON.stringify(setStreakBody(1))],
        ["PATCH", PATCH, JSON.stringify(removeBody())],
        ["PATCH", PATCH, JSON.stringify(addBody())],
        ["GET", SESSION, undefined],
        ["GET", `${API}/user/due`, undefined],
    ])("refuses %s %s without permission", (method, url, body) => {
        expect(() => send(method, url, body)).toThrow("Not allowed");
        expect(fakeFetch).not.toHaveBeenCalled();
    });

    it.each([
        ["an unregistered review ID", setStreakBody(1, [44])],
        ["two IDs, one whitelisted", setStreakBody(1, [11, 44])],
        ["two whitelisted IDs", setStreakBody(1, [11, 22])],
        ["an ID as a string", setStreakBody(1, ["11"])],
        ["an empty list", setStreakBody(1, [])],
        ["an ID not in a list", setStreakBody(1, 11)],
        ["an extra key", { ...setStreakBody(1), deck_id: null }],
        ["a missing key", { action_type: "set_streak", review_ids: [11] }],
        ["a stage above 銀行's original", setStreakBody(9)],
        ["stage 0", setStreakBody(0, [22])],
        ["stage 13", setStreakBody(13, [22])],
        ["stage 1.5", setStreakBody(1.5)],
        ["a stage as a string", setStreakBody("1")],
        ["mark_known", { ...setStreakBody(1), action_type: "mark_known" }],
        ["reset", { action_type: "reset", review_ids: [11] }],
        ["no action_type", { review_ids: [11] }],
        ["removing 銀行", removeBody(1030, 11)],
        ["adding 銀行", addBody(1030)],
        ["銀行's ID on a removal", removeBody(71552, 11)],
        ["を's ID on です", removeBody(71552, 33)],
        ...[2, 21, 1030, 71552, 103062].flatMap((id): [string, object][] => [
            [`adding grammar point ${id}`, addBody(id, "GrammarPoint")],
            [
                `removing grammar point ${id}`,
                removeBody(id, 22, "GrammarPoint"),
            ],
        ]),
        ["another word", addBody(5)],
        ["an ID as text", addBody("71552")],
        ["a longer pair", { ...addBody(), reviewables: [["Vocab", 71552, 2]] }],
        [
            "two items",
            {
                ...addBody(),
                reviewables: [
                    ["Vocab", 71552],
                    ["Vocab", 103062],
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
        const record = await found(GINKOU);
        const guard = allowWrites();
        const others = [
            { type: "Vocab", id: 1 },
            { type: "GrammarPoint", id: 1030 },
        ] as const;
        for (const other of others) {
            expect(() => guard.register(other, record)).toThrow(
                "Not registered",
            );
            expect(() =>
                guard.register(GINKOU, {
                    ...record,
                    review: { ...record.review, item: other },
                }),
            ).toThrow("Not registered");
        }
        expect(() =>
            send("PATCH", PATCH, JSON.stringify(setStreakBody(1))),
        ).toThrow("registered review ID");
    });
});

/** The write run's steps, in the live file's order. */
async function everything(run: Run): Promise<void> {
    await add(run);
    await lower(run);
    expect(await reviewSession()).toBeNull();
    await raise(run);
    await climb(run);
    await remove(run);
}

// 銀行 as it is now (Master, nothing counted), and lower with a history.
describe.each([
    { stage: 12, studied: 0, accuracy: null, read: 100 },
    { stage: 8, studied: 2, accuracy: 50, read: 50 },
])("with 銀行 at stage $stage", ({ stage, studied, accuracy, read }) => {
    beforeEach(() => {
        Object.assign(ginkou(), { streak: stage, studied, accuracy });
    });

    const expectAsBefore = () => {
        expect(ginkou()).toMatchObject({ streak: stage, removed: false });
        expect(ginkou().next).toBeGreaterThan(Date.now());
        expect(desu().removed).toBe(true);
        expect(wo().removed).toBe(true);
    };

    describe("the write run", () => {
        it("passes, and leaves the items as they were", async () => {
            const run = await prepare();
            await everything(run);
            await restore(run);

            expectAsBefore();
            expect(sessions()).toHaveLength(1);
            expect(writes().map((c) => c.action)).toEqual([
                "add",
                "add",
                "set_streak",
                "set_streak",
                ...Array<string>(12).fill("set_streak"),
                "remove",
                "remove",
            ]);
            expect(printed()).toContain(
                `銀行 as it was: stage ${stage}, next review 2026-12-28T10:30:00.000Z, studied ${studied} times, accuracy ${read}`,
            );
            expect(printed()).toContain("です as it was: removed from reviews");
            expect(printed()).toContain("Close all Bunpro tabs");
        });

        it.each([
            [
                "adding を fails",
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
        ] as const)("restores the items when %s", async (_, faulty) => {
            const run = await prepare();
            fault = faulty;
            await expect(everything(run)).rejects.toThrow();
            await restore(run);
            expectAsBefore();
        });
    });

    describe("the write run's restore", () => {
        async function changed(): Promise<Run> {
            const run = await prepare();
            run.changed.add(run.ginkou).add(run.desu).add(run.wo);
            return run;
        }
        const inReviews = { removed: false, streak: 3, next: NOW + DAY };

        it("leaves items that are as before alone", async () => {
            await restore(await changed());
            expect(writes()).toEqual([]);
        });

        it("leaves items it didn't change alone, due or not", async () => {
            const run = await prepare();
            ginkou().next = NOW;
            Object.assign(desu(), inReviews);
            await restore(run);
            expect(writes()).toEqual([]);
        });

        it("raises 銀行 if it was lowered", async () => {
            const run = await changed();
            Object.assign(ginkou(), { streak: 1, next: NOW });
            await restore(run);
            expectAsBefore();
            expect(writes()).toHaveLength(1);
            expect(printed()).toContain("not restored exactly");
        });

        it("lowers and raises 銀行 at its stage but due", async () => {
            const run = await changed();
            ginkou().next = NOW;
            await restore(run);
            expectAsBefore();
            expect(ginkou().next).toBeGreaterThan(NOW + DAY);
            expect(writes().map((c) => c.stage)).toEqual([stage - 1, stage]);
        });

        it("removes words left in reviews", async () => {
            const run = await changed();
            Object.assign(desu(), inReviews);
            await restore(run);
            expect(desu().removed).toBe(true);
            expect(writes().map((c) => c.action)).toEqual(["remove"]);
        });

        it("only reports 銀行 removed from reviews meanwhile", async () => {
            const run = await changed();
            Object.assign(ginkou(), { streak: 0, next: null, removed: true });
            await expect(restore(run)).rejects.toThrow(
                `銀行 was stage ${stage}`,
            );
            expect(writes()).toEqual([]);
        });

        it("reports an item it can't read, and restores the others", async () => {
            const run = await changed();
            Object.assign(desu(), inReviews);
            let reads = 0;
            // 銀行 comes first: both of its reads fail.
            fault = (c) =>
                c.path === "/reviews/hydrate_reviewables" && ++reads <= 2
                    ? "fail"
                    : null;
            await expect(restore(run)).rejects.toThrow(
                `銀行 was stage ${stage}, next review 2026-12-28T10:30:00.000Z; it couldn't be read`,
            );
            expect(desu().removed).toBe(true);
        });

        it("reports an item it can't write, and restores the others", async () => {
            const run = await changed();
            ginkou().streak = 1;
            Object.assign(desu(), inReviews);
            fault = once((c) => c.method === "PATCH", "fail");
            await expect(restore(run)).rejects.toThrow(
                new RegExp(
                    `銀行 was stage ${stage}.*now stage 1 \\(Bunpro .* responded 500\\)`,
                ),
            );
            expect(ginkou().streak).toBe(1);
            expect(desu().removed).toBe(true);
        });

        it("reports a word that stays in reviews", async () => {
            const run = await changed();
            Object.assign(desu(), inReviews);
            Object.assign(wo(), inReviews);
            fault = once((c) => c.action === "remove", "fail");
            await expect(restore(run)).rejects.toThrow(
                "です was removed from reviews; now stage 3",
            );
            expect(wo().removed).toBe(true);
        });

        it("says nothing is wrong if only a write's reply was lost", async () => {
            const run = await changed();
            ginkou().streak = 1;
            fault = once((c) => c.method === "PATCH", "lose");
            await restore(run);
            expectAsBefore();
        });
    });
});

describe("the write run's preconditions and dates", () => {
    it.each<[string, () => void]>([
        ["銀行 with no record", () => items.shift()],
        ["銀行 removed", () => (ginkou().removed = true)],
        ["銀行 on FSRS", () => (ginkou().fsrs = true)],
        ["銀行 in wrap-up", () => (ginkou().misses = 1)],
        ["銀行 at stage 2", () => (ginkou().streak = 2)],
        ["銀行 due", () => (ginkou().next = Date.now())],
        ["銀行 with no next review", () => (ginkou().next = null)],
        ["です with no record", () => items.splice(1, 1)],
        ["です in reviews", () => (desu().removed = false)],
        ["です with reviews counted", () => (desu().studied = 1)],
        ["です on FSRS", () => (desu().fsrs = true)],
        ["を in wrap-up", () => (wo().misses = 1)],
        ["を in reviews", () => (wo().removed = false)],
    ])("changes nothing with %s", async (_, spoil) => {
        spoil();
        await expect(prepare()).rejects.toThrow("Nothing was changed");
        expect(writes()).toEqual([]);
        expect(() => send("PATCH", PATCH, JSON.stringify(addBody()))).toThrow(
            "Not allowed",
        );
    });

    it("says to remove a word a killed run left in reviews", async () => {
        desu().removed = false;
        await expect(prepare()).rejects.toThrow("on Bunpro by hand");
    });

    it("fails on a raise dated too late or too early", async () => {
        const run = await prepare();
        await lower(run);
        for (const wrong of [27, 20]) {
            ginkou().streak = 1;
            days[8] = wrong;
            await expect(raise(run)).rejects.toThrow("expected");
        }
    });

    it("checks only that a raise to Master is in the future", async () => {
        ginkou().streak = 12;
        const run = await prepare();
        await lower(run);
        days[12] = 1;
        await raise(run);
    });
});

describe("the decision to open a review session", () => {
    const entry = (type: string, id: number, nextReview: number) => ({
        type,
        id,
        nextReview,
    });
    const due = entry("Vocab", 1030, NOW);
    const later = entry("Vocab", 5, NOW + 1);
    const grammar = entry("GrammarPoint", 5, NOW - 1);

    it("opens it when only whitelisted vocab is due", () => {
        expect(sessionBlocker([grammar, due, later], 1, NOW)).toBeNull();
    });

    it.each([
        [
            "another due review",
            [due, entry("Vocab", 5, NOW)],
            2,
            "1 due vocab reviews aren't whitelisted",
        ],
        [
            "an unreadable time",
            [entry("Vocab", 5, NaN)],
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
        const run = await prepare();
        await add(run);
        items.push({ ...review("Vocab", 5, 44, 3), next: NOW });
        expect(await reviewSession()).toBe(
            "1 due vocab reviews aren't whitelisted",
        );
        expect(sessions()).toEqual([]);
    });
});

describe("the check of a session's start", () => {
    const entry = (type: string, id: number) => ({
        data: record({ ...review(type, id, 11, 1), next: NOW }),
    });
    const good = {
        review_session_id: 1,
        pending_wrapup: [entry("Vocab", 71552)],
        pending_attempt: [entry("Vocab", 1030), entry("Vocab", 103062)],
        total_pending_attempt_count: 2,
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
        const reply = { ...good, pending_attempt: [] };
        expect(sessionProblems(reply)).toEqual([
            "銀行 isn't in either list",
            "を isn't in either list",
        ]);
    });

    it("counts other items, and names unreadable entries by place", () => {
        const reply = {
            ...good,
            pending_wrapup: [
                entry("Vocab", 71552),
                entry("GrammarPoint", 1030),
                {},
            ],
        };
        expect(sessionProblems(reply)).toEqual([
            "entry 4: not a review record",
            "2 entries aren't whitelisted items",
        ]);
    });
});
