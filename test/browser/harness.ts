/**
 * One test's browser context: its tabs, all requests of which are answered
 * here, and what went wrong in them.
 */
import { readFile } from "node:fs/promises";

import type { BrowserContext, HTTPRequest, Page } from "puppeteer-core";

import { GM_xmlhttpRequest } from "../fakes/gm";
import { LINK } from "../load";
import { html, pageApi } from "./bunproPage";
import type { Launched } from "./launch";
import { type GmDetails, type GmReply, preload } from "./tampermonkey";

const SITE = "https://bunpro.jp";
const API = "https://api.bunpro.jp/api/frontend";
const ANKI = "http://127.0.0.1:8765";
const CORS = {
    "access-control-allow-origin": SITE,
    "access-control-allow-methods": "GET, POST, PATCH",
    "access-control-allow-headers": "authorization, content-type",
};

type NotYet = false | null | undefined;

/** Waits until `check` gives something truthy, and gives that. */
export async function until<T>(
    check: () => T | NotYet | Promise<T | NotYet>,
    what: string,
    ms = 15_000,
): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
        const found = await check();
        if (found) return found;
        if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
}

/** The fakes' GM_xmlhttpRequest, for a page. They never touch the network. */
function fromFakes(details: GmDetails): Promise<GmReply> {
    return new Promise((resolve) =>
        GM_xmlhttpRequest({
            ...details,
            onload: (response) => resolve({ event: "load", response }),
            onerror: () => resolve({ event: "error" }),
            ontimeout: () => resolve({ event: "timeout" }),
        }),
    );
}

export interface Tab {
    page: Page;
    /** The console's lines, as "type: text". */
    lines: string[];
    /** Waits for the line of a sync check, e.g. "load" or "manual full". */
    checked: (trigger: string) => Promise<unknown>;
}

export interface Session {
    /** A new tab on `path`, loaded. */
    open: (path?: string) => Promise<Tab>;
    /** Closes the context; then, everything that shouldn't have happened. */
    close: () => Promise<string[]>;
}

export async function session(
    { browser, downloads }: Launched,
    userscript: string,
    values: Record<string, unknown> = {},
): Promise<Session> {
    const source = await readFile(userscript, "utf8");
    const context: BrowserContext = await browser.createBrowserContext({
        downloadBehavior: { policy: "allow", downloadPath: downloads },
    });
    const script = preload(source, { ankiLink: LINK, ...values });
    const problems: string[] = [];

    async function reply(request: HTTPRequest): Promise<void> {
        const url = new URL(request.url());
        const method = request.method();
        const unexpected = () =>
            problems.push(
                `unexpected request: ${method} ${url.host}${url.pathname}`,
            );
        if (url.protocol === "data:" || url.protocol === "blob:") {
            await request.continue();
        } else if (url.origin === SITE && method === "GET") {
            await request.respond({
                contentType: "text/html; charset=utf-8",
                body: html(),
            });
        } else if (request.url().startsWith(`${API}/`)) {
            if (method === "OPTIONS") {
                await request.respond({ status: 204, headers: CORS });
                return;
            }
            const sent = request.hasPostData()
                ? await request.fetchPostData()
                : undefined;
            const [status, body] = pageApi(
                method,
                request.url().slice(API.length),
                sent === undefined ? undefined : JSON.parse(sent),
            );
            if (status === 404 || status === 405) unexpected();
            await request.respond({
                status,
                headers: CORS,
                contentType: "application/json",
                body: JSON.stringify(body),
            });
        } else {
            unexpected();
            await request.abort();
        }
    }

    async function open(path = "/dashboard"): Promise<Tab> {
        const page = await context.newPage();
        const lines: string[] = [];
        page.on("console", (message) => {
            const line = `${message.type()}: ${message.text()}`;
            lines.push(line);
            // "warn" or "warning", by browser.
            if (/^(error|warn)/.test(line)) problems.push(line);
        });
        page.on("pageerror", (error) =>
            problems.push(`uncaught: ${String(error)}`),
        );
        await page.setRequestInterception(true);
        page.on("request", (request) => {
            void reply(request).catch((error: unknown) => {
                // A request of a tab being closed can't be answered.
                if (!page.isClosed())
                    problems.push(`interception failed: ${String(error)}`);
            });
        });
        await page.exposeFunction("__gmRequest", async (json: string) => {
            const details = JSON.parse(json) as GmDetails;
            if (![ANKI, API].some((to) => details.url.startsWith(to)))
                problems.push(
                    `unexpected request: ${details.method} ${details.url}`,
                );
            return JSON.stringify(await fromFakes(details));
        });
        await page.evaluateOnNewDocument(script);
        await page.goto(SITE + path);
        return {
            page,
            lines,
            checked: (trigger) =>
                until(
                    () =>
                        lines.some((line) =>
                            /[ :]/.test(
                                line.split(
                                    `[bunpro-fsrs] check ${trigger}`,
                                )[1] ?? "",
                            ),
                        ),
                    `a ${trigger} check`,
                ),
        };
    }

    return {
        open,
        close: async () => {
            await context.close();
            return problems;
        },
    };
}
