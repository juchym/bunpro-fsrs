/**
 * Bunpro's frontend API, authenticated the way Bunpro's own app does: with the
 * token from its readable `frontend_api_token` cookie.
 */
import { requestJson } from "@/http";

export const API_BASE = "https://api.bunpro.jp/api/frontend";
const TOKEN_COOKIE = "frontend_api_token";

export class BunproError extends Error {
    override name = "BunproError";
}

export async function bunproRequest<T>(
    method: "GET" | "POST" | "PATCH",
    path: string,
    body?: unknown,
): Promise<T> {
    const token = readCookie(TOKEN_COOKIE);
    if (!token) throw new BunproError("Not signed in to Bunpro.");
    const res = await requestJson({
        method,
        url: API_BASE + path,
        headers: {
            Accept: "application/json",
            Authorization: `Token token=${token}`,
        },
        body,
        timeout: 60_000,
    });
    if (res.status === 401)
        throw new BunproError("Bunpro says you're signed out.");
    if (res.status < 200 || res.status >= 300) {
        throw new BunproError(`Bunpro ${path} responded ${res.status}`);
    }
    return res.body as T;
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
