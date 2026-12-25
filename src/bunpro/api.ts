/**
 * Bunpro's frontend API, authenticated the way Bunpro's own app does: with the
 * token from its readable `frontend_api_token` cookie.
 */
import { type JsonResponse, requestJson } from "@/http";

const API_BASE = "https://api.bunpro.jp/api/frontend";
const TOKEN_COOKIE = "frontend_api_token";

export class BunproError extends Error {
    override name = "BunproError";
}

/**
 * Bunpro answered in a way the script doesn't expect (another format, or it
 * refused the request): trying again won't help.
 */
export class BunproChangedError extends BunproError {
    override name = "BunproChangedError";
}

/** No token, or Bunpro doesn't take it: up to the user to sign in. */
export class BunproSignedOutError extends BunproError {
    override name = "BunproSignedOutError";
}

/** The reply to a request; anything but success (or 304, "unchanged") throws. */
async function bunproCall(
    method: "GET" | "POST" | "PATCH",
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
): Promise<JsonResponse> {
    const token = readCookie(TOKEN_COOKIE);
    if (!token) throw new BunproSignedOutError("Not signed in to Bunpro.");
    const res = await requestJson({
        method,
        url: API_BASE + path,
        headers: {
            Accept: "application/json",
            Authorization: `Token token=${token}`,
            ...headers,
        },
        body,
        timeout: 60_000,
    });
    if (res.status === 401)
        throw new BunproSignedOutError("Bunpro says you're signed out.");
    if (res.status !== 304 && (res.status < 200 || res.status >= 300)) {
        // A 4xx refuses the request as it is, except those that may pass: a
        // block (403, as bot protection gives), a timeout or a rate limit.
        const refused =
            res.status >= 400 &&
            res.status < 500 &&
            ![403, 408, 429].includes(res.status);
        const Failure = refused ? BunproChangedError : BunproError;
        throw new Failure(`Bunpro ${path} responded ${res.status}`);
    }
    return res;
}

export async function bunproRequest<T>(
    method: "GET" | "POST" | "PATCH",
    path: string,
    body?: unknown,
): Promise<T> {
    return (await bunproCall(method, path, body)).body as T;
}

/**
 * GETs `path` unless Bunpro's reply is still the one with this ETag: null
 * then (304, no body), else the new body and its ETag.
 */
export async function bunproRequestIfChanged(
    path: string,
    etag: string | null,
): Promise<{ body: unknown; etag: string | null } | null> {
    const res = await bunproCall(
        "GET",
        path,
        undefined,
        etag === null ? {} : { "If-None-Match": etag },
    );
    return res.status === 304 ? null : { body: res.body, etag: res.etag };
}

/** Whether Bunpro's API token cookie is there (signed in, as far as we can tell). */
export const signedIn = () => readCookie(TOKEN_COOKIE) !== null;

function readCookie(name: string): string | null {
    for (const pair of document.cookie.split(";")) {
        const i = pair.indexOf("=");
        if (i !== -1 && pair.slice(0, i).trim() === name) {
            const value = decodeURIComponent(pair.slice(i + 1)).trim();
            return value === "" ? null : value;
        }
    }
    return null;
}
