/** Tampermonkey's API (`$`), in memory: storage, and requests to the fakes. */
import { anki, bunpro, LostReply, world } from "./world";

const ANKI = "http://127.0.0.1:8765";
const BUNPRO = "https://api.bunpro.jp/api/frontend";

export function GM_getValue<T>(key: string, fallback?: T): T {
    const w = world();
    return w.gm.has(key)
        ? (structuredClone(w.gm.get(key)) as T)
        : (fallback as T);
}

export function GM_setValue(key: string, value: unknown): void {
    world().gm.set(key, structuredClone(value));
}

export function GM_deleteValue(key: string): void {
    world().gm.delete(key);
}

/** The modern API object: present unless a test takes it away (a stale dev loader). */
export let GM: object | undefined = {};
export function removeGM(): void {
    GM = undefined;
}

export function GM_registerMenuCommand(name: string, run: () => void): void {
    world().menu.set(name, run);
}

interface Request {
    method: string;
    url: string;
    headers?: Record<string, string>;
    data?: string;
    onload: (res: {
        status: number;
        response: unknown;
        responseHeaders: string;
    }) => void;
    onerror: () => void;
    ontimeout: () => void;
}

/** Answers on a later task, as a real request would. */
export function GM_xmlhttpRequest(req: Request): void {
    const raw = req.url.startsWith(ANKI)
        ? world().ankiReplies.shift()
        : undefined;
    if (raw && "throws" in raw) throw raw.throws;
    setTimeout(() => {
        const body: unknown =
            req.data === undefined ? undefined : JSON.parse(req.data);
        if (req.url.startsWith(ANKI)) {
            if (raw && "timeout" in raw) {
                req.ontimeout();
                return;
            }
            if (world().ankiDown && !raw) {
                req.onerror();
                return;
            }
            let response: {
                status: number;
                response: unknown;
                responseHeaders: string;
            };
            try {
                response = raw
                    ? {
                          status: raw.status ?? 200,
                          response: raw.body,
                          responseHeaders: "",
                      }
                    : {
                          status: 200,
                          responseHeaders: "",
                          response: anki(req.url.slice(ANKI.length), body),
                      };
            } catch (error) {
                if (!(error instanceof LostReply)) throw error;
                req.ontimeout();
                return;
            }
            req.onload(response);
            return;
        }
        if (req.url.startsWith(BUNPRO)) {
            // A request the fake can't take (a script bug) fails as a 500,
            // so the test fails instead of waiting forever for an answer.
            let answer: [number, unknown, Record<string, string>?];
            try {
                answer = bunpro(
                    req.method,
                    req.url.slice(BUNPRO.length),
                    body,
                    req.headers ?? {},
                );
            } catch (error) {
                console.error("[fake Bunpro]", error);
                answer = [500, null];
            }
            const [status, response, headers = {}] = answer;
            req.onload({
                status,
                response,
                // As Tampermonkey gives them: lines of "name: value".
                responseHeaders: Object.entries(headers)
                    .map(([name, value]) => `${name}: ${value}\r\n`)
                    .join(""),
            });
            return;
        }
        req.onerror();
    }, 0);
}
