/**
 * A stand-in for Tampermonkey in the page: the functions the userscript header
 * grants, and the script started at document-start. It isn't Tampermonkey: the
 * script runs in the page's own world, not a sandbox.
 *
 * The values are in the origin's localStorage: synchronous, shared by the tabs,
 * kept over reloads, and its `storage` event tells the other tabs. Requests go
 * to Node, to the fakes' GM_xmlhttpRequest.
 */

/** What the test reaches in the page. */
interface Tampermonkey {
    /** When the script was started (performance.now()). */
    startedAt: number;
    /** Runs a menu command. */
    menu: (name: string) => void;
}

/** A request as it goes to Node: GM_xmlhttpRequest's details, no callbacks. */
export interface GmDetails {
    method: string;
    url: string;
    headers?: Record<string, string>;
    data?: string;
}

/** What Node answers: which callback to call, and with what. */
export type GmReply =
    | {
          event: "load";
          response: {
              status: number;
              response: unknown;
              responseHeaders: string;
          };
      }
    | { event: "error" | "timeout" };

declare global {
    interface Window {
        __tm: Tampermonkey;
        /** Node's side of GM_xmlhttpRequest: JSON both ways. */
        __gmRequest: (details: string) => Promise<string>;
    }
}

interface Config {
    version: string;
    /** The header's @grant names, in the order of `run`'s parameters. */
    grants: string[];
    /** The values before the first page load. */
    seed: Record<string, unknown>;
}

type Listener = (
    key: string,
    oldValue: unknown,
    newValue: unknown,
    remote: boolean,
) => void;

type Callbacks = {
    onload: (res: unknown) => void;
    onerror: () => void;
    ontimeout: () => void;
};

/** Runs in the page: it may use nothing from outside itself. */
function standIn(config: Config, run: (...gm: unknown[]) => void): void {
    if (location.origin !== "https://bunpro.jp" || window !== window.top)
        return;
    const PREFIX = "tm:";
    if (localStorage.getItem("seeded") === null) {
        for (const [key, value] of Object.entries(config.seed))
            localStorage.setItem(PREFIX + key, JSON.stringify(value));
        localStorage.setItem("seeded", "true");
    }
    const parse = (raw: string | null): unknown =>
        raw === null ? undefined : JSON.parse(raw);
    const listeners = new Map<number, [string, Listener]>();
    let nextId = 1;
    const tell = (
        key: string,
        old: string | null,
        value: string | null,
        remote: boolean,
    ) => {
        for (const [name, listener] of [...listeners.values()])
            if (name === key) listener(key, parse(old), parse(value), remote);
    };
    window.addEventListener("storage", (event) => {
        if (event.key?.startsWith(PREFIX))
            tell(
                event.key.slice(PREFIX.length),
                event.oldValue,
                event.newValue,
                true,
            );
    });
    const write = (key: string, value: string | null) => {
        const old = localStorage.getItem(PREFIX + key);
        if (value === null) localStorage.removeItem(PREFIX + key);
        else localStorage.setItem(PREFIX + key, value);
        tell(key, old, value, false);
    };
    const menu = new Map<string, () => void>();
    const granted: Record<string, unknown> = {
        GM_getValue: (key: string, fallback: unknown) => {
            const raw = localStorage.getItem(PREFIX + key);
            return raw === null ? fallback : parse(raw);
        },
        GM_setValue: (key: string, value: unknown) =>
            write(key, JSON.stringify(value)),
        GM_deleteValue: (key: string) => write(key, null),
        GM_addValueChangeListener: (key: string, listener: Listener) => {
            listeners.set(nextId, [key, listener]);
            return nextId++;
        },
        GM_removeValueChangeListener: (id: number) => listeners.delete(id),
        GM_info: { script: { version: config.version } },
        GM_registerMenuCommand: (name: string, command: () => void) =>
            menu.set(name, command),
        GM_xmlhttpRequest: (details: GmDetails & Callbacks) => {
            const { onload, onerror, ontimeout, ...plain } = details;
            void window.__gmRequest(JSON.stringify(plain)).then((json) => {
                const reply = JSON.parse(json) as GmReply;
                if (reply.event === "load") onload(reply.response);
                else if (reply.event === "error") onerror();
                else ontimeout();
            });
        },
    };
    const start = () => {
        window.__tm = {
            startedAt: performance.now(),
            menu: (name) => menu.get(name)?.(),
        };
        run(...config.grants.map((name) => granted[name]));
    };
    // As Tampermonkey's document-start: once there is an <html>, which is
    // before the parser runs the page's first script.
    const root = (): HTMLElement | null => document.documentElement;
    if (root()) start();
    else
        new MutationObserver((_, observer) => {
            if (!root()) return;
            observer.disconnect();
            start();
        }).observe(document, { childList: true });
}

/** The preload script that runs the built userscript `source` under the stand-in. */
export function preload(source: string, seed: Record<string, unknown>): string {
    const header = (name: string) =>
        [...source.matchAll(new RegExp(`^// @${name}\\s+(\\S+)`, "gm"))].map(
            (match) => match[1] ?? "",
        );
    const config: Config = {
        version: header("version")[0] ?? "",
        grants: header("grant"),
        seed,
    };
    const run = `function (${config.grants.join(", ")}) {\n${source}\n}`;
    return `(${standIn.toString()})(${JSON.stringify(config)}, ${run});`;
}
