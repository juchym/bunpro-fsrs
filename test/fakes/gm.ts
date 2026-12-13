/** Tampermonkey's API (`$`), in memory: storage, and requests to the fakes. */
import { anki, bunpro, world } from "./world";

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

export function GM_registerMenuCommand(): void {}

interface Request {
    method: string;
    url: string;
    data?: string;
    onload: (res: { status: number; response: unknown }) => void;
    onerror: () => void;
    ontimeout: () => void;
}

/** Answers on a later task, as a real request would. */
export function GM_xmlhttpRequest(req: Request): void {
    setTimeout(() => {
        const body: unknown =
            req.data === undefined ? undefined : JSON.parse(req.data);
        if (req.url.startsWith(ANKI)) {
            if (world().ankiDown) return req.onerror();
            return req.onload({
                status: 200,
                response: anki(req.url.slice(ANKI.length), body),
            });
        }
        if (req.url.startsWith(BUNPRO)) {
            const [status, response] = bunpro(
                req.method,
                req.url.slice(BUNPRO.length),
                body,
            );
            return req.onload({ status, response });
        }
        req.onerror();
    }, 0);
}
