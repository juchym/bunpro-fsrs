/** `pnpm test:bunpro`'s guard and checks, without the network. */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
    historyProblems,
    recordProblems,
    settingsProblems,
    totalProblems,
    userProblems,
} from "./live/checks";
import { GM_xmlhttpRequest, lastReply, readToken } from "./live/gm";

const API = "https://api.bunpro.jp/api/frontend";

afterEach(() => {
    vi.unstubAllGlobals();
});

const stubFetch = (reply: () => Promise<Response>) => {
    const fetch =
        vi.fn<(url: URL, init: RequestInit) => Promise<Response>>(reply);
    vi.stubGlobal("fetch", fetch);
    return fetch;
};

const json = (body: unknown, init?: ResponseInit) => () =>
    Promise.resolve(new Response(JSON.stringify(body), init));

/** Sends, and says how it ended. */
const send = (method: string, url: string, timeout?: number) =>
    new Promise<unknown>((resolve) => {
        GM_xmlhttpRequest({
            method,
            url,
            ...(timeout === undefined ? {} : { timeout }),
            onload: resolve,
            onerror: () => resolve("error"),
            ontimeout: () => resolve("timeout"),
        });
    });

describe("the live run's requests", () => {
    it.each([
        ["GET", "/user"],
        ["GET", "/user/advanced_settings"],
        ["GET", "/user_stats/review_queue"],
        ["GET", "/summary/last_24_hours"],
        ["GET", "/summary/last_session"],
        ["GET", "/reviewables/grammar_point/%E3%82%92?locale=en"],
        ["GET", "/reviewables/vocab/銀行?locale=en"],
        ["GET", "/decks/cgwh1b"],
        ["POST", "/reviews/hydrate_reviewables"],
        ["POST", "/decks/cgwh1b/contents/matches"],
        ["POST", "/decks/cgwh1b/contents"],
    ])("sends %s %s, never following a redirect", async (method, path) => {
        const fetch = stubFetch(json({}));
        await send(method, API + path);
        const [url, init] = fetch.mock.calls[0] ?? [];
        expect(url?.href).toContain(
            "dangerously_authenticate_using_api_token=true",
        );
        expect(init).toMatchObject({ method, redirect: "error" });
    });

    it.each([
        ["GET", `${API}/reviews/quiz_index`],
        ["PATCH", `${API}/reviews/update_via_action_type`],
        ["PATCH", `${API}/user`],
        ["POST", `${API}/user`],
        ["GET", `${API}/reviews/hydrate_reviewables`],
        ["get", `${API}/user`],
        ["GET", `${API}/user/`],
        ["GET", `${API}/decks/x/../../reviews/quiz_index`],
        ["GET", `${API}/decks/%2e%2e/reviews/quiz_index`],
        ["GET", `${API}/decks/..%2Freviews%2Fquiz_index`],
        ["GET", `${API}/decks/..%5Creviews`],
        ["GET", `${API}/decks/..\\reviews\\quiz_index`],
        ["GET", "https://api.bunpro.jp/api/other/user"],
        ["GET", "https://api.bunpro.jp/api/frontendx/user"],
        ["GET", "https://bunpro.jp/api/frontend/user"],
        ["GET", "http://api.bunpro.jp/api/frontend/user"],
        ["GET", "https://api.bunpro.jp.example.com/api/frontend/user"],
    ])("refuses %s %s before sending", (method, url) => {
        const fetch = stubFetch(json({}));
        const request = () =>
            GM_xmlhttpRequest({
                method,
                url,
                onload: () => undefined,
                onerror: () => undefined,
                ontimeout: () => undefined,
            });
        expect(request).toThrow("Not allowed");
        expect(fetch).not.toHaveBeenCalled();
    });

    it("gives the status, JSON and header lines, and keeps the reply", async () => {
        stubFetch(json({ a: 1 }, { status: 201, headers: { etag: 'W/"1"' } }));
        const res = await send("GET", `${API}/user`);
        expect(res).toMatchObject({ status: 201, response: { a: 1 } });
        expect(res).toHaveProperty(
            "responseHeaders",
            expect.stringContaining('etag: W/"1"\r\n'),
        );
        expect(lastReply("GET /user")).toEqual({ a: 1 });
    });

    it("gives null for a reply that isn't JSON", async () => {
        stubFetch(() => Promise.resolve(new Response(null, { status: 304 })));
        expect(await send("GET", `${API}/user`)).toMatchObject({
            status: 304,
            response: null,
        });
    });

    it("reports a failed request and a timed out one", async () => {
        stubFetch(() => Promise.reject(new TypeError("fetch failed")));
        expect(await send("GET", `${API}/user`)).toBe("error");

        vi.stubGlobal(
            "fetch",
            (_url: URL, init: RequestInit) =>
                new Promise((_, reject) => {
                    init.signal?.addEventListener("abort", () =>
                        reject(init.signal?.reason as Error),
                    );
                }),
        );
        expect(await send("GET", `${API}/user`, 1)).toBe("timeout");
    });
});

describe("the live run's token", () => {
    it("is taken from BUNPRO_TOKEN", () => {
        expect(readToken({ BUNPRO_TOKEN: "abc.123" })).toBe("abc.123");
    });

    it("is required, and never in CI", () => {
        expect(() => readToken({})).toThrow("Set BUNPRO_TOKEN");
        expect(() => readToken({ CI: "", BUNPRO_TOKEN: "abc" })).toThrow("CI");
    });

    it.each(["se cret", "secret\n", "secret\u00e9"])(
        "is refused, unquoted, if it can't go in a header (%j)",
        (token) => {
            expect(() => readToken({ BUNPRO_TOKEN: token })).toThrow(
                /^BUNPRO_TOKEN must be printable ASCII without spaces \(check for stray quotes or line breaks\)\.$/,
            );
        },
    );
});

const keysOf = (path: string) => path.split(/[.[\]]+/).filter(Boolean);

function object(value: unknown): object {
    if (typeof value !== "object" || value === null)
        throw new Error("no object there");
    return value;
}

const at = (value: unknown, keys: string[]): unknown =>
    keys.reduce<unknown>(
        (node, key) => Reflect.get(object(node), key) as unknown,
        value,
    );

/** `reply` with the value at `path` replaced, or removed if `value` is undefined. */
function changed(reply: unknown, path: string, value: unknown): unknown {
    const copy = structuredClone(reply);
    const keys = keysOf(path);
    const last = keys.pop() ?? "";
    const node = object(at(copy, keys));
    if (value === undefined) Reflect.deleteProperty(node, last);
    else Reflect.set(node, last, value);
    return copy;
}

const user = {
    user: {
        data: {
            attributes: {
                srs_interval_modifier_grammar: 1,
                srs_interval_modifier_vocab: 1.5,
            },
        },
    },
};

const settings = {
    data: {
        attributes: {
            allow_recurring_mastered_grammar: true,
            allow_recurring_mastered_vocab: false,
        },
    },
};

const records = {
    data: [
        {
            id: "7",
            attributes: {
                reviewable_type: "Vocab",
                reviewable_id: 1030,
                streak: 3,
                next_review: "2026-12-25T10:00:00.000Z",
                times_studied: 4,
                accuracy: null,
                is_recurring_mastered: false,
                complete: true,
                updated_at: "2026-12-24T10:00:00.000Z",
                started_studying_at: null,
                review_misses: 0,
                is_fsrs: false,
            },
        },
    ],
};

const history = {
    history_objects: [
        { type: "review", status: true, time: "2026-12-25 10:00:00 +0000" },
        {
            type: "self_study_review",
            status: false,
            time: "2026-12-25 09:00:00 +0000",
        },
    ],
    review_sessions: { data: [{ id: "1" }] },
};

const matches = { total: 2 };
const matchesProblems = (reply: unknown) => totalProblems(reply, 2);

/** A value of another type than the good one. */
const OTHER: Record<string, unknown> = {
    string: 5,
    number: "5",
    boolean: "true",
    object: "x",
};

describe.each([
    {
        name: "user",
        problems: userProblems,
        good: user,
        fields: [
            "user.data.attributes.srs_interval_modifier_grammar",
            "user.data.attributes.srs_interval_modifier_vocab",
        ],
    },
    {
        name: "settings",
        problems: settingsProblems,
        good: settings,
        fields: [
            "data.attributes.allow_recurring_mastered_grammar",
            "data.attributes.allow_recurring_mastered_vocab",
        ],
    },
    {
        name: "review records",
        problems: recordProblems,
        good: records,
        fields: [
            "data",
            "data[0].id",
            ...Object.keys(records.data[0]?.attributes ?? {}).map(
                (key) => `data[0].attributes.${key}`,
            ),
        ],
    },
    {
        name: "history",
        problems: historyProblems,
        good: history,
        fields: [
            "history_objects",
            "history_objects[0].type",
            "history_objects[0].status",
            "history_objects[0].time",
            "review_sessions.data",
            "review_sessions.data[0].id",
        ],
    },
    {
        name: "deck matches",
        problems: matchesProblems,
        good: matches,
        fields: ["total"],
    },
])("the live check of $name", ({ problems, good, fields }) => {
    it("finds nothing wrong with a good reply", () => {
        expect(problems(good)).toEqual([]);
    });

    it.each(fields)("names %s when it's gone or another type", (path) => {
        const name = path.split(".").at(-1) ?? "";
        const value = at(good, keysOf(path));
        for (const bad of [undefined, OTHER[typeof value]])
            expect(problems(changed(good, path, bad)).join()).toContain(name);
    });
});

describe("the live check of values", () => {
    it.each([
        ["data[0].attributes.streak", 13],
        ["data[0].attributes.streak", 1.5],
        ["data[0].attributes.updated_at", "soon"],
        ["data[0].attributes.started_studying_at", "soon"],
    ])("refuses %s = %j, without quoting it", (path, value) => {
        const [problem] = recordProblems(changed(records, path, value));
        expect(problem).toContain(path);
        expect(problem).not.toContain(String(value));
    });

    it.each([
        ["history_objects[0].type", "new_kind"],
        ["history_objects[0].time", "2026-12-25 10:30:00 +0000"],
        ["history_objects[0].time", "2026-12-25T10:00:00Z"],
    ])("refuses %s = %j", (path, value) => {
        expect(historyProblems(changed(history, path, value))).toEqual([
            expect.stringContaining(path),
        ]);
    });

    it("says what was there instead", () => {
        expect(totalProblems({ total: null }, 2)).toEqual([
            "total: expected number, got null",
        ]);
        expect(totalProblems({ total: [] }, 2)).toEqual([
            "total: expected number, got array",
        ]);
    });

    it("notices a count other than the items read", () => {
        expect(totalProblems(matches, 1)).toEqual([
            "total: differs from the number of items read",
        ]);
    });
});
