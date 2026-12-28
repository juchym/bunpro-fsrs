/**
 * The shim between Bunpro's frontend and its backend.
 *
 * The script wraps the page's own `window.fetch` (an injected <script>, not
 * the userscript sandbox: in Firefox the page can't call functions defined in
 * the sandbox). Every request passes through one table of routes, ROUTES in
 * the page hook below, and that table is the only place that decides which
 * requests are looked at. A route has a name, a URL, a method, whether it
 * needs a string body and, optionally:
 *
 * - `before`: runs before the request goes out and may return a promise the
 *   request waits for (a hold, see `hold`); what it resolves to is handed on;
 * - `after`: runs on an OK reply, with the reply, the request and what
 *   `before` resolved to: it reports what it saw to the script;
 * - `onFail`: runs when the request threw or got a reply that isn't OK.
 *
 * Principles:
 * - The page's reply is never faked or altered: the hook returns exactly what
 *   the page's fetch returned (a clone is read when a route needs the data).
 * - Bunpro's UI is never touched.
 * - Everything fails open: a hold always releases on its timeout, and a route
 *   that throws is logged and the request goes out regardless.
 * - An answer is never held beyond ACK_WAIT_MS, the wait for the script to
 *   mark it as in flight.
 * - The start of a review session (`GET reviews/quiz_index`) is held, never
 *   beyond the limit `installShim` is given (a setting): the script makes the
 *   items due on Bunpro match Anki's first, so the session loads exactly those.
 * - The page's reads of its due counts (`GET user/due`, `GET user/queue`) are
 *   the last hold, never beyond DUE_HOLD_MS: the script lets a sync that is
 *   running finish first, so the counts shown are those after it. Reads that
 *   follow the script's own focus nudge are not held.
 *
 * The hook reports to the script with DOM events whose detail is a JSON
 * string, which crosses the boundary in every userscript manager. The event
 * names are exported for the script-side watchers (answers.ts).
 */
import { pageHead } from "@/util";

export const EVENT = "bunpro-fsrs:answer";
export const START_EVENT = "bunpro-fsrs:answer-start";
export const ACK_EVENT = "bunpro-fsrs:answer-ack";
export const FAILED_EVENT = "bunpro-fsrs:answer-failed";
/** How long the page waits for the script's acknowledgement before sending the request anyway. */
const ACK_WAIT_MS = 1000;
/** How long the page holds a read of its due counts while a sync runs. */
const DUE_HOLD_MS = 3000;
/** The longest wait `setTimeout` takes: given a longer one, it fires at once. */
const MAX_TIMER_MS = 2 ** 31 - 1;
export const DUE_START_EVENT = "bunpro-fsrs:due-start";
export const DUE_ACK_EVENT = "bunpro-fsrs:due-ack";
export const SESSION_START_EVENT = "bunpro-fsrs:session-start";
export const SESSION_ACK_EVENT = "bunpro-fsrs:session-ack";
export const ACTION_EVENT = "bunpro-fsrs:review-action";
export const LESSON_EVENT = "bunpro-fsrs:lessons";
export const PENDING_EVENT = "bunpro-fsrs:pending-reviews";
export const HYDRATED_EVENT = "bunpro-fsrs:reviews-read";
export const REFRESH_EVENT = "bunpro-fsrs:refresh-due";
/** A page read this soon after our own focus nudge is taken to be its effect. */
const NUDGE_WINDOW_MS = 2000;

/**
 * Runs in the page. Plain JavaScript source with no imports. `sessionHoldMs`:
 * how long, at most, the start of a review session is held.
 */
const pageHook = (sessionHoldMs: number) => `(() => {
    if (window.__bunproFsrsHook) return;
    window.__bunproFsrsHook = true;
    // When the script last fired a focus itself. A real focus (the user coming
    // back to the tab) never sets it, so the script can tell the two apart.
    let nudgedAt = -Infinity;
    // Bunpro re-fetches its due counts (review button, badge) on window focus.
    document.addEventListener(${JSON.stringify(REFRESH_EVENT)}, () => {
        nudgedAt = Date.now();
        window.dispatchEvent(new Event("focus"));
    });
    const pageFetch = window.fetch;
    const send = (event, detail) => {
        try {
            document.dispatchEvent(new CustomEvent(event, { detail: JSON.stringify(detail) }));
        } catch (error) {
            console.error("[bunpro-fsrs] answer hook", error);
        }
    };
    // Holds a request: tells the script with a start event (the detail and a
    // token), then waits for an ack event with that token or for ms to pass,
    // whichever comes first (so a broken script never holds Bunpro up).
    // Resolves to the token.
    const hold = (startEvent, ackEvent, detail, ms) => new Promise((resolve) => {
        const token = Math.random().toString(36).slice(2) + Date.now().toString(36);
        const done = () => {
            clearTimeout(timer);
            document.removeEventListener(ackEvent, onAck);
            resolve(token);
        };
        const onAck = (e) => { if (e.detail === token) done(); };
        const timer = setTimeout(done, ms);
        document.addEventListener(ackEvent, onAck);
        send(startEvent, { token, ...detail });
    });
    // Lesson quiz items: review ID, item and its title and slug.
    const reportLessons = async (response) => {
        const data = await response.clone().json();
        const items = [];
        for (const entry of (data && data.pending_attempt) || []) {
            const a = entry.data && entry.data.attributes;
            const item = (entry.included || []).find((i) => i.type !== "study_question");
            if (!a || !item) continue;
            items.push({
                reviewId: Number(entry.data.id),
                type: a.reviewable_type,
                id: a.reviewable_id,
                title: item.attributes.title,
                slug: item.attributes.slug,
            });
        }
        send(${JSON.stringify(LESSON_EVENT)}, items);
    };
    // The reviews Bunpro's app loads when a review page opens (its own request,
    // read as it passes): the records only, nothing else of the reply.
    const reportPending = async (response) => {
        const data = await response.clone().json();
        const reviews = [];
        for (const list of [data && data.pending_wrapup, data && data.pending_attempt]) {
            for (const entry of list || []) {
                if (entry.data) reviews.push({ id: entry.data.id, attributes: entry.data.attributes });
            }
        }
        send(${JSON.stringify(PENDING_EVENT)}, reviews);
    };
    // The reviews in the page's own read of items, and the items it asked for.
    // nudged: the read followed our own focus nudge, not the user's doing.
    const reportHydrated = async (response, request) => {
        const data = await response.clone().json();
        const reviewIds = data.data.map((entry) => Number(entry.id));
        send(${JSON.stringify(HYDRATED_EVENT)}, {
            reviewIds,
            reviewables: JSON.parse(request.body).reviewables,
            nudged: request.nudged,
        });
    };
    const API = "https:\\\\/\\\\/api\\\\.bunpro\\\\.jp\\\\/api\\\\/frontend\\\\/";
    const url = (path) => new RegExp("^" + API + path + "(?:\\\\?|$)");
    // Every request the script looks at, and nothing else.
    const ROUTES = [
        {
            // The final answer of a review or lesson item. Announced before it
            // goes out and reported after, under the token of the hold.
            name: "answer",
            url: url("reviews\\\\/(\\\\d+)\\\\/update"),
            method: "POST",
            needsBody: true,
            before: (request) =>
                hold(${JSON.stringify(START_EVENT)}, ${JSON.stringify(ACK_EVENT)}, { reviewId: Number(request.match[1]) }, ${ACK_WAIT_MS}),
            after: (response, request, token) =>
                send(${JSON.stringify(EVENT)}, { reviewId: Number(request.match[1]), body: request.body, token }),
            onFail: (request, token) => send(${JSON.stringify(FAILED_EVENT)}, { token }),
        },
        {
            name: "lesson",
            url: url("learn\\\\/quiz"),
            method: "POST",
            needsBody: false,
            after: (response) => reportLessons(response),
        },
        {
            name: "pending reviews",
            url: url("reviews\\\\/quiz_index"),
            method: "GET",
            needsBody: false,
            // The request that opens a review session loads the items due on
            // Bunpro now: held until the script has made them match Anki's.
            before: () =>
                hold(${JSON.stringify(SESSION_START_EVENT)}, ${JSON.stringify(SESSION_ACK_EVENT)}, {}, ${sessionHoldMs}),
            after: (response) => reportPending(response),
        },
        {
            // The review button and badge counts, read on load and on focus.
            // Held while a sync runs, so they show the counts after it. Not
            // held after our own nudge: the sync has made its writes by then.
            name: "due counts",
            url: url("user\\\\/(?:due|queue)"),
            method: "GET",
            needsBody: false,
            before: (request) =>
                request.nudged
                    ? undefined
                    : hold(${JSON.stringify(DUE_START_EVENT)}, ${JSON.stringify(DUE_ACK_EVENT)}, {}, ${DUE_HOLD_MS}),
        },
        {
            // Reset, set stage and the like, from the item's page or a review list.
            name: "action",
            url: url("reviews(?:\\\\/\\\\d+)?\\\\/update_via_action_type"),
            method: "PATCH",
            needsBody: true,
            after: (response, request) => send(${JSON.stringify(ACTION_EVENT)}, { body: request.body }),
        },
        {
            // The page re-reads the items it shows when an item page opens and
            // when the tab regains focus. Not bookmarks/hydrate_reviewables
            // (another reply).
            name: "hydrate",
            url: url("reviews\\\\/hydrate_reviewables"),
            method: "POST",
            needsBody: true,
            after: (response, request) => reportHydrated(response, request),
        },
    ];
    const logged = (name) => (error) => console.error("[bunpro-fsrs] " + name + " hook", error);
    // The routes that look at this request, each with what its before gave.
    // A route whose before failed is left out: it never saw the request start.
    const begin = async (request) => {
        const engaged = [];
        for (const route of ROUTES) {
            const match = route.url.exec(request.url);
            if (!match || route.method !== request.verb) continue;
            if (route.needsBody && request.body === null) continue;
            const routed = { ...request, match };
            try {
                engaged.push({ route, request: routed, held: route.before && (await route.before(routed)) });
            } catch (error) {
                logged(route.name)(error);
            }
        }
        return engaged;
    };
    const finish = (engaged, response) => {
        for (const { route, request, held } of engaged) {
            try {
                if (response.ok && route.after) {
                    Promise.resolve(route.after(response, request, held)).catch(logged(route.name));
                } else if (!response.ok && route.onFail) {
                    route.onFail(request, held);
                }
            } catch (error) {
                logged(route.name)(error);
            }
        }
    };
    window.fetch = async function (input, init) {
        let engaged = [];
        try {
            const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            const method = (init && init.method) || (input instanceof Request ? input.method : "GET");
            engaged = await begin({
                url: href,
                verb: method.toUpperCase(),
                body: init && typeof init.body === "string" ? init.body : null,
                nudged: Date.now() - nudgedAt <= ${NUDGE_WINDOW_MS},
            });
        } catch (error) {
            logged("answer")(error);
        }
        let response;
        try {
            response = await pageFetch.apply(this, arguments);
        } catch (error) {
            finish(engaged, { ok: false });
            throw error;
        }
        finish(engaged, response);
        return response;
    };
})();`;

/** Installs the hook in the page, before Bunpro's app loads (@run-at document-start). */
export function installShim(sessionHoldMs: number): void {
    const script = document.createElement("script");
    // A huge setting must mean "very long", not "no wait".
    script.textContent = pageHook(Math.min(sessionHoldMs, MAX_TIMER_MS));
    (pageHead() ?? document.documentElement).append(script);
    script.remove();
}
