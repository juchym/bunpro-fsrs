/**
 * Tampermonkey's API (`$`) for `pnpm test:bunpro`: storage in memory, and
 * requests to the real Bunpro, limited to the ones that only read. The write
 * run (`pnpm test:bunpro:write`) may allow more: see guard.ts. It also paces
 * its requests, waits out Bunpro's rate limit and sends a read again that a
 * 502, 503 or 504 answered.
 */
import { setTimeout } from "node:timers/promises";

import { type WriteGuard, writeGuard } from "./guard";

const ORIGIN = "https://api.bunpro.jp";
const BASE = "/api/frontend";

/** Bunpro's community docs: about one request a second is reliable. */
const PACE_MS = 1000;
/** After a 429, 30 to 60 s have been enough; no Retry-After was seen. */
const LIMIT_WAIT_MS = 60_000;
/** Bunpro or its gateway is briefly unavailable. */
const UNAVAILABLE = new Set([502, 503, 504]);
const UNAVAILABLE_WAIT_MS = 10_000;
const RETRIES = 3;

/**
 * What may be sent, as paths under BASE: anything else is refused. Never
 * `/reviews/quiz_index` (it opens a review session) or a PATCH, unless
 * allowWrites was called.
 */
const ALLOWED = new Map([
    [
        "GET",
        /^\/(user|user\/advanced_settings|user_stats\/review_queue|summary\/(last_24_hours|last_session)|reviewables\/(grammar_point|vocab)\/[^/]+|decks\/[^/]+)$/,
    ],
    [
        "POST",
        /^\/(reviews\/hydrate_reviewables|decks\/[^/]+\/contents(\/matches)?)$/,
    ],
]);

/** The token to sign in with; its errors never quote it. */
export function readToken(env: Record<string, string | undefined>): string {
    if (env["CI"] !== undefined)
        throw new Error("Not run in CI: it asks the real Bunpro.");
    const token = env["BUNPRO_TOKEN"];
    if (!token)
        throw new Error(
            "Set BUNPRO_TOKEN to your Bunpro API token, in .env in the repo root or in the environment.",
        );
    // fetch quotes a header value it can't send in its error.
    if (!/^[\x21-\x7e]+$/.test(token))
        throw new Error(
            "BUNPRO_TOKEN must be printable ASCII without spaces (check for stray quotes or line breaks).",
        );
    return token;
}

const store = new Map<string, unknown>();

export const GM_getValue = (key: string, fallback?: unknown): unknown =>
    store.has(key) ? structuredClone(store.get(key)) : fallback;

export function GM_setValue(key: string, value: unknown): void {
    store.set(key, structuredClone(value));
}

export function GM_deleteValue(key: string): void {
    store.delete(key);
}

// One run is one tab: nothing to listen to.
export const GM_addValueChangeListener = () => 0;
export const GM_removeValueChangeListener = () => undefined;

const replies = new Map<string, unknown>();

/** The body of the last reply to `route` ("GET /user"), as Bunpro sent it. */
export const lastReply = (route: string): unknown => replies.get(route);

interface Request {
    method: string;
    url: string;
    headers?: Record<string, string>;
    data?: string;
    timeout?: number;
    onload: (res: {
        status: number;
        response: unknown;
        responseHeaders: string;
    }) => void;
    onerror: () => void;
    ontimeout: () => void;
}

/** A request the guard has let through. */
interface Allowed {
    req: Request;
    url: URL;
    route: string;
    /** The read-only run may send it too: it changes nothing. */
    read: boolean;
}

let writes: WriteGuard | null = null;

/** Settles when the newest slot is done; null if none is under way. */
let lastSlot: Promise<void> | null = null;
/** When the next slot may start, ms. */
let freeAt = 0;
/** What `together` has collected; null outside it. */
let group: Allowed[] | null = null;

/** Only for the write run: lets through what the new guard allows. */
export function allowWrites(): WriteGuard {
    writes = writeGuard();
    lastSlot = null;
    freeAt = 0;
    return writes;
}

export function forbidWrites(): void {
    writes = null;
}

/** The URL to send and its route; throws unless the request may be sent. */
function allow(
    method: string,
    raw: string,
    body: string | undefined,
): Omit<Allowed, "req"> {
    // Checked and sent in its normalised form, with any ".." resolved.
    const url = new URL(raw);
    const path = url.pathname.slice(BASE.length);
    const read =
        url.origin === ORIGIN &&
        url.pathname.startsWith(`${BASE}/`) &&
        // A server may read an encoded slash as another path.
        !/%2f|%5c/i.test(path) &&
        ALLOWED.get(method)?.test(path) === true;
    if (!read) {
        const refused = `Not allowed: ${method} ${url.origin}${url.pathname}`;
        if (!writes) throw new Error(refused);
        const reason = writes.refusal(method, raw, body);
        if (reason !== null) throw new Error(`${refused} (${reason})`);
    }
    return { url, route: `${method} ${path}`, read };
}

export function GM_xmlhttpRequest(req: Request): void {
    const { url, route, read } = allow(req.method, req.url, req.data);
    // An account API token gets a 401 without this (checked 2026-12-25); the
    // token in the browser's cookie, which the script uses, needs none.
    url.searchParams.set("dangerously_authenticate_using_api_token", "true");
    const allowed = { req, url, route, read };
    // The read-only run makes few requests: sent as they come.
    if (!writes) void exchange(allowed).then(({ deliver }) => deliver());
    else if (group) group.push(allowed);
    else enqueue([allowed]);
}

/**
 * Sends the requests `make` makes at once, in one slot: for copies that must
 * reach Bunpro at the same moment.
 */
export function together<T>(make: () => T): T {
    const made: Allowed[] = [];
    group = made;
    try {
        return make();
    } finally {
        group = null;
        if (made.length > 0) enqueue(made);
    }
}

/** When everything queued so far has had its reply. */
export const idle = (): Promise<void> => lastSlot ?? Promise.resolve();

/** One slot after another, so nothing is sent while one waits. */
function enqueue(batch: Allowed[]): void {
    const before = lastSlot;
    const slot: Promise<void> = (
        before ? before.then(() => sendSlot(batch)) : sendSlot(batch)
    ).then(() => {
        if (lastSlot === slot) lastSlot = null;
    });
    lastSlot = slot;
}

async function sendSlot(batch: Allowed[]): Promise<void> {
    const early = freeAt - Date.now();
    if (early > 0) await setTimeout(early);
    for (let retries = 0; ; retries++) {
        freeAt = Date.now() + batch.length * PACE_MS;
        const replies = await Promise.all(batch.map(exchange));
        // Copies aren't sent again: seconds apart, they'd count differently.
        const again = replies.find((reply) => reply.again)?.again;
        if (!again || batch.length > 1 || retries === RETRIES) {
            for (const { deliver } of replies) deliver();
            return;
        }
        // It says why the run stands still.
        console.log(
            `${again.why}: ${batch[0]?.route} again in ${again.wait / 1000} s`,
        );
        await setTimeout(again.wait);
    }
}

/** Why a request is to be sent again, and after how long. */
interface Again {
    why: string;
    wait: number;
}

/**
 * A 429 refuses a request unhandled. After the others a write may have been
 * applied, so only a read is sent again.
 */
function sendAgain(status: number, read: boolean): Again | null {
    if (status === 429)
        return { why: "429, too many requests", wait: LIMIT_WAIT_MS };
    return read && UNAVAILABLE.has(status)
        ? { why: `${status}, Bunpro unavailable`, wait: UNAVAILABLE_WAIT_MS }
        : null;
}

/** How a request went; `deliver` tells whoever made it. */
interface Outcome {
    again: Again | null;
    deliver: () => void;
}

/** Sends a request, once. */
async function exchange({ req, url, route, read }: Allowed): Promise<Outcome> {
    let res: Response;
    let text: string;
    try {
        res = await fetch(url, {
            method: req.method,
            headers: req.headers ?? {},
            body: req.data ?? null,
            // The token must not follow a redirect.
            redirect: "error",
            signal: req.timeout ? AbortSignal.timeout(req.timeout) : null,
        });
        text = await res.text();
    } catch (error) {
        const timedOut =
            error instanceof Error && error.name === "TimeoutError";
        return {
            again: null,
            deliver: timedOut ? req.ontimeout : req.onerror,
        };
    }
    const body = parseJson(text);
    replies.set(route, body);
    const reply = {
        status: res.status,
        response: body,
        // As Tampermonkey gives them: lines of "name: value".
        responseHeaders: [...res.headers]
            .map(([name, value]) => `${name}: ${value}\r\n`)
            .join(""),
    };
    return {
        again: sendAgain(res.status, read),
        deliver: () => req.onload(reply),
    };
}

/** Null if it isn't JSON, as Tampermonkey gives it; a parse error would quote it. */
function parseJson(text: string): unknown {
    try {
        return JSON.parse(text) as unknown;
    } catch {
        return null;
    }
}
