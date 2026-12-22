/**
 * AnkiConnect.
 *
 * - `anki`: the legacy API (version 6), which has most actions.
 * - `ankiRpc`: the JSON-RPC API at /api/v1, for what only it reports
 *   (e.g. `collection.get` → scheduler).
 */
import { type JsonResponse, NetworkError, requestJson } from "@/http";
import { setAnkiReachable } from "@/status";

const ANKI_URL = "http://127.0.0.1:8765";

export class AnkiError extends Error {
    override name = "AnkiError";
}

async function post(path: string, body: unknown): Promise<unknown> {
    let res: JsonResponse;
    try {
        res = await requestJson({ method: "POST", url: ANKI_URL + path, body });
    } catch (error) {
        if (error instanceof NetworkError) {
            setAnkiReachable(false);
            throw new AnkiError(
                "Can't reach AnkiConnect. Is Anki running with AnkiConnect installed?",
            );
        }
        throw error;
    }
    setAnkiReachable(true);
    if (res.status === 403) {
        throw new AnkiError(
            "AnkiConnect refused the request. Accept its permission prompt in Anki, or add this origin to webCorsOriginList in AnkiConnect's config.",
        );
    }
    if (res.status !== 200)
        throw new AnkiError(`AnkiConnect responded ${res.status}`);
    return res.body;
}

export async function anki<T>(action: string, params: object = {}): Promise<T> {
    const body = (await post("", { action, version: 6, params })) as {
        result?: T;
        error?: string | null;
    } | null;
    if (!body || typeof body !== "object" || !("result" in body)) {
        throw new AnkiError(`AnkiConnect ${action}: unexpected response`);
    }
    if (body.error) throw new AnkiError(`AnkiConnect ${action}: ${body.error}`);
    return body.result;
}

/** What cardsInfo and notesInfo give in place of a card or note deleted since it was found. */
export type Gone = Record<string, never>;

export const isFound = <T extends object>(info: T | Gone): info is T =>
    Object.keys(info).length > 0;

/**
 * Several actions in one request. Each AnkiConnect request costs ~50 ms, so
 * batches matter. A failed action gives null; the others still run.
 */
export async function ankiMulti<T>(
    actions: { action: string; params?: object }[],
): Promise<(T | null)[]> {
    const results = await anki<
        ({ result?: T; error?: string | null } | null)[]
    >("multi", {
        actions: actions.map((a) => ({ ...a, version: 6 })),
    });
    return results.map((r) => (r && !r.error ? (r.result ?? null) : null));
}

export async function ankiRpc<T>(
    method: string,
    params: object = {},
): Promise<T> {
    const body = (await post("/api/v1", {
        jsonrpc: "2.0",
        id: 1,
        method,
        params,
    })) as {
        result?: T;
        error?: { message?: string };
    } | null;
    if (!body || typeof body !== "object") {
        throw new AnkiError(`AnkiConnect ${method}: unexpected response`);
    }
    if (body.error) {
        throw new AnkiError(
            `AnkiConnect ${method}: ${body.error.message ?? JSON.stringify(body.error)}`,
        );
    }
    if (!("result" in body)) {
        throw new AnkiError(`AnkiConnect ${method}: unexpected response`);
    }
    return body.result;
}
