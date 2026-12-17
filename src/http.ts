/**
 * JSON requests through Tampermonkey (GM_xmlhttpRequest): not subject to CORS
 * or the sandbox's limits on calling page functions. Each host needs @connect.
 */
import { GM_xmlhttpRequest } from "$";

export interface JsonResponse {
    status: number;
    body: unknown;
    /** The reply's ETag header, if it has one. */
    etag: string | null;
}

export class NetworkError extends Error {
    override name = "NetworkError";
}

export function requestJson(options: {
    method: "GET" | "POST" | "PATCH";
    url: string;
    headers?: Record<string, string>;
    body?: unknown;
    timeout?: number;
}): Promise<JsonResponse> {
    const started = performance.now();
    return new Promise((resolve, reject) => {
        GM_xmlhttpRequest({
            method: options.method,
            url: options.url,
            headers: { "Content-Type": "application/json", ...options.headers },
            ...(options.body === undefined
                ? {}
                : { data: JSON.stringify(options.body) }),
            responseType: "json",
            // Auth goes in headers; no cookies needed.
            anonymous: true,
            timeout: options.timeout ?? 30_000,
            onload: (res) => {
                if (import.meta.env.DEV) {
                    const body = options.body as
                        { action?: string; method?: string } | undefined;
                    console.debug(
                        `[bunpro-fsrs] ${Math.round(performance.now() - started)} ms ${options.method} ${new URL(options.url).pathname} ${body?.action ?? body?.method ?? ""}`,
                    );
                }
                resolve({
                    status: res.status,
                    body: res.response,
                    etag:
                        /^etag:\s*(.+?)\s*$/im.exec(res.responseHeaders)?.[1] ??
                        null,
                });
            },
            onerror: () =>
                reject(
                    new NetworkError(
                        `Can't reach ${new URL(options.url).host}`,
                    ),
                ),
            ontimeout: () =>
                reject(
                    new NetworkError(`${new URL(options.url).host} timed out`),
                ),
        });
    });
}
