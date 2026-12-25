/**
 * Tampermonkey's API (`$`) for `pnpm test:bunpro`: storage in memory, and
 * requests to the real Bunpro, limited to the ones that only read. The write
 * run (`pnpm test:bunpro:write`) may allow more: see guard.ts.
 */
import { type WriteGuard, writeGuard } from "./guard";

const ORIGIN = "https://api.bunpro.jp";
const BASE = "/api/frontend";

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

let writes: WriteGuard | null = null;

/** Only for the write run: lets through what the new guard allows. */
export function allowWrites(): WriteGuard {
    writes = writeGuard();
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
): { url: URL; route: string } {
    // Checked and sent in its normalised form, with any ".." resolved.
    const url = new URL(raw);
    const path = url.pathname.slice(BASE.length);
    const reads =
        url.origin === ORIGIN &&
        url.pathname.startsWith(`${BASE}/`) &&
        // A server may read an encoded slash as another path.
        !/%2f|%5c/i.test(path) &&
        ALLOWED.get(method)?.test(path);
    if (!reads) {
        const refused = `Not allowed: ${method} ${url.origin}${url.pathname}`;
        if (!writes) throw new Error(refused);
        const reason = writes.refusal(method, raw, body);
        if (reason !== null) throw new Error(`${refused} (${reason})`);
    }
    return { url, route: `${method} ${path}` };
}

export function GM_xmlhttpRequest(req: Request): void {
    const { url, route } = allow(req.method, req.url, req.data);
    // An account API token gets a 401 without this (checked 2026-12-25); the
    // token in the browser's cookie, which the script uses, needs none.
    url.searchParams.set("dangerously_authenticate_using_api_token", "true");
    void send(req, url, route);
}

async function send(req: Request, url: URL, route: string): Promise<void> {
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
        if (error instanceof Error && error.name === "TimeoutError")
            req.ontimeout();
        else req.onerror();
        return;
    }
    const body = parseJson(text);
    replies.set(route, body);
    req.onload({
        status: res.status,
        response: body,
        // As Tampermonkey gives them: lines of "name: value".
        responseHeaders: [...res.headers]
            .map(([name, value]) => `${name}: ${value}\r\n`)
            .join(""),
    });
}

/** Null if it isn't JSON, as Tampermonkey gives it; a parse error would quote it. */
function parseJson(text: string): unknown {
    try {
        return JSON.parse(text) as unknown;
    } catch {
        return null;
    }
}
