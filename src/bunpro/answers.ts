/**
 * Watches the answers Bunpro records.
 *
 * Bunpro sends one `POST /reviews/{id}/update` per final answer, when the user
 * moves on to the next item (an undone attempt is never sent). A miss sends a
 * second request from the wrap-up re-ask. Ghost and self-study reviews use
 * their own routes and are ignored here. Changes to reviews made on the page
 * (reset, set stage: `PATCH /reviews/update_via_action_type`) are reported too,
 * and so are the page's own reads of items (`POST /reviews/hydrate_reviewables`).
 *
 * Bunpro counts an answer as soon as it has the request, but it is reported
 * only once Bunpro has replied. So before an answer request goes out, the page
 * announces it and waits (at most ACK_WAIT_MS) for the script to mark it as in
 * flight and acknowledge; after the reply it reports the answer, or that the
 * request failed, under the same token.
 *
 * The fetch wrapper runs in the page itself (an injected <script>), not in the
 * userscript sandbox: in Firefox the page can't call functions defined in the
 * sandbox. It reports answers with a DOM event whose detail is a JSON string,
 * which crosses the boundary in every userscript manager.
 */
import * as z from "@/schema";
import { queueChanged } from "@/storage";
import {
    readReview,
    ReviewRecord,
    type ItemRef,
    type ReviewState,
} from "./items";
import { isReviewableType } from "./reviews";
import { pageHead } from "@/util";

const EVENT = "bunpro-fsrs:answer";
const START_EVENT = "bunpro-fsrs:answer-start";
const ACK_EVENT = "bunpro-fsrs:answer-ack";
const FAILED_EVENT = "bunpro-fsrs:answer-failed";
/** How long the page waits for the script's acknowledgement before sending the request anyway. */
const ACK_WAIT_MS = 1000;
const ACTION_EVENT = "bunpro-fsrs:review-action";
const LESSON_EVENT = "bunpro-fsrs:lessons";
const PENDING_EVENT = "bunpro-fsrs:pending-reviews";
const HYDRATED_EVENT = "bunpro-fsrs:reviews-read";
const REFRESH_EVENT = "bunpro-fsrs:refresh-due";
/** Bunpro re-fetches its due counts on focus at most once per 5 s (SWR's focusThrottleInterval). */
const FOCUS_THROTTLE_MS = 5000;
/** A page read this soon after our own focus nudge is taken to be its effect. */
const NUDGE_WINDOW_MS = 2000;

/** Runs in the page. Plain JavaScript source with no imports. */
const PAGE_HOOK = `(() => {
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
    const ANSWER = /^https:\\/\\/api\\.bunpro\\.jp\\/api\\/frontend\\/reviews\\/(\\d+)\\/update(?:\\?|$)/;
    const LESSON = /^https:\\/\\/api\\.bunpro\\.jp\\/api\\/frontend\\/learn\\/quiz(?:\\?|$)/;
    // Reset, set stage and the like, from the item's page or a review list.
    const ACTION = /^https:\\/\\/api\\.bunpro\\.jp\\/api\\/frontend\\/reviews(?:\\/\\d+)?\\/update_via_action_type(?:\\?|$)/;
    // The page re-reads the items it shows when an item page opens and when the
    // tab regains focus. Not bookmarks/hydrate_reviewables (another reply).
    const HYDRATE = /^https:\\/\\/api\\.bunpro\\.jp\\/api\\/frontend\\/reviews\\/hydrate_reviewables(?:\\?|$)/;
    const PENDING = /^https:\\/\\/api\\.bunpro\\.jp\\/api\\/frontend\\/reviews\\/quiz_index(?:\\?|$)/;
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
        document.dispatchEvent(new CustomEvent(${JSON.stringify(LESSON_EVENT)}, { detail: JSON.stringify(items) }));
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
        document.dispatchEvent(new CustomEvent(${JSON.stringify(PENDING_EVENT)}, { detail: JSON.stringify(reviews) }));
    };
    // The reviews in the page's own read of items, and the items it asked for.
    // nudged: the read followed our own focus nudge, not the user's doing.
    const reportHydrated = async (response, body, nudged) => {
        const data = await response.clone().json();
        const reviewIds = data.data.map((entry) => Number(entry.id));
        send(${JSON.stringify(HYDRATED_EVENT)}, { reviewIds, reviewables: JSON.parse(body).reviewables, nudged });
    };
    const send = (event, detail) => {
        try {
            document.dispatchEvent(new CustomEvent(event, { detail: JSON.stringify(detail) }));
        } catch (error) {
            console.error("[bunpro-fsrs] answer hook", error);
        }
    };
    // Tells the script an answer request is about to go out, and waits for its
    // acknowledgement (or gives up, so a broken script never holds Bunpro up).
    const announce = (reviewId) => new Promise((resolve) => {
        const token = Math.random().toString(36).slice(2) + Date.now().toString(36);
        const done = () => {
            clearTimeout(timer);
            document.removeEventListener(${JSON.stringify(ACK_EVENT)}, onAck);
            resolve(token);
        };
        const onAck = (e) => { if (e.detail === token) done(); };
        const timer = setTimeout(done, ${ACK_WAIT_MS});
        document.addEventListener(${JSON.stringify(ACK_EVENT)}, onAck);
        send(${JSON.stringify(START_EVENT)}, { token, reviewId });
    });
    window.fetch = async function (input, init) {
        const nudged = Date.now() - nudgedAt <= ${NUDGE_WINDOW_MS};
        let url = "";
        let verb = "GET";
        let token = null;
        try {
            url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            const method = (init && init.method) || (input instanceof Request ? input.method : "GET");
            verb = method.toUpperCase();
            const match = ANSWER.exec(url);
            if (match && verb === "POST" && init && typeof init.body === "string") {
                token = await announce(Number(match[1]));
            }
        } catch (error) {
            console.error("[bunpro-fsrs] answer hook", error);
        }
        let response;
        try {
            response = await pageFetch.apply(this, arguments);
        } catch (error) {
            if (token) send(${JSON.stringify(FAILED_EVENT)}, { token });
            throw error;
        }
        try {
            if (LESSON.test(url) && response.ok && verb === "POST") {
                reportLessons(response).catch((error) => console.error("[bunpro-fsrs] lesson hook", error));
            }
            if (HYDRATE.test(url) && response.ok && verb === "POST" && init && typeof init.body === "string") {
                reportHydrated(response, init.body, nudged).catch((error) => console.error("[bunpro-fsrs] hydrate hook", error));
            }
            if (PENDING.test(url) && response.ok && verb === "GET") {
                reportPending(response).catch((error) => console.error("[bunpro-fsrs] pending reviews hook", error));
            }
            if (ACTION.test(url) && response.ok && verb === "PATCH" && init && typeof init.body === "string") {
                send(${JSON.stringify(ACTION_EVENT)}, { body: init.body });
            }
            if (token && response.ok) {
                send(${JSON.stringify(EVENT)}, { reviewId: Number(ANSWER.exec(url)[1]), body: init.body, token });
            } else if (token) {
                send(${JSON.stringify(FAILED_EVENT)}, { token });
            }
        } catch (error) {
            console.error("[bunpro-fsrs] answer hook", error);
        }
        return response;
    };
})();`;

const Detail = z.object({
    reviewId: z.number(),
    body: z.string(),
    token: z.string(),
});
/** `[type, id]` pairs, as in the `reviewables` of Bunpro's requests. */
const Reviewables = z.array(z.array(z.union([z.string(), z.number()])));
const HydratedDetail = z.object({
    reviewIds: z.array(z.number()),
    reviewables: Reviewables,
    nudged: z.boolean(),
});
const ActionDetail = z.object({ body: z.string() });
const ActionBody = z.object({
    action_type: z.string(),
    review_ids: z.optional(z.array(z.number())),
});
const ActionItems = z.object({ reviewables: Reviewables });
const StartDetail = z.object({ token: z.string(), reviewId: z.number() });
const FailedDetail = z.object({ token: z.string() });

const AnswerBody = z.object({ correct: z.boolean() });

export interface BunproAnswer {
    reviewId: number;
    /** The token of the request, which the script marked as in flight. */
    token: string;
    correct: boolean;
    /** When Bunpro confirmed the answer (ms since epoch). */
    at: number;
}

const LessonItems = z.array(
    z.object({
        reviewId: z.number(),
        type: z.string(),
        id: z.number(),
        title: z.string(),
        slug: z.string(),
    }),
);

export type LessonItem = z.infer<typeof LessonItems>[number];

/**
 * Items of each lesson quiz Bunpro loads (`POST /learn/quiz`), reported by the
 * page hook. Lesson answers use the same `/reviews/{id}/update` request as
 * reviews; that answer makes the review active.
 */
export function watchLessons(onLessons: (items: LessonItem[]) => void): void {
    listen(LESSON_EVENT, LessonItems, "lesson items", onLessons);
}

/**
 * The reviews Bunpro's app loads when a review page opens (`GET
 * /reviews/quiz_index`), reported by the page hook: those waiting for their
 * wrap-up and those mid-attempt. The script never sends that request itself
 * (each one opens a review session on the account).
 */
export function watchPendingReviews(
    onReviews: (reviews: ReviewState[]) => void,
): void {
    listen(PENDING_EVENT, z.array(ReviewRecord), "pending reviews", (records) =>
        onReviews(records.flatMap((record) => readReview(record) ?? [])),
    );
}

/**
 * Changes made on Bunpro's page to reviews (reset, set stage, ...), reported
 * by the page hook once Bunpro took them: the review IDs they name, or null if
 * the request doesn't say which. The script's own changes (streak.ts) go out
 * through GM_xmlhttpRequest, not the page's fetch, so they never come back here.
 */
export function watchReviewActions(
    onAction: (reviewIds: number[] | null) => void,
): void {
    listen(ACTION_EVENT, ActionDetail, "a review action", ({ body }) => {
        queueChanged();
        onAction(reviewIdsOf(body));
    });
}

/**
 * The page's own reads of items (`POST /reviews/hydrate_reviewables`, when an
 * item page opens or the tab regains focus), reported by the page hook: the
 * IDs of the reviews in the reply, removed ones too. Like the changes above,
 * the script's own reads never come back here: they go out through
 * GM_xmlhttpRequest, not the page's fetch. Reads that follow the script's own
 * focus nudge (refreshDueCounts) are left out: they only echo its last write.
 */
export function watchPageReads(onRead: (reviewIds: number[]) => void): void {
    listen(
        HYDRATED_EVENT,
        HydratedDetail,
        "a page read",
        ({ reviewIds, nudged }) => {
            if (reviewIds.length && !nudged) onRead(reviewIds);
        },
    );
}

export interface PageChange {
    reviewIds: number[];
    items: ItemRef[];
}

/**
 * Everything the page changed or re-read about reviews (an action or a read),
 * for the item panel: the review IDs and the items it names. Reads after the
 * script's own nudge count too, so the panel follows its move. Returns a function
 * that stops listening.
 */
export function watchPageChanges(
    onChange: (change: PageChange) => void,
): () => void {
    const stops = [
        listen(ACTION_EVENT, ActionDetail, "a review action", ({ body }) =>
            onChange({
                reviewIds: reviewIdsOf(body) ?? [],
                items: itemsOf(body),
            }),
        ),
        listen(
            HYDRATED_EVENT,
            HydratedDetail,
            "a page read",
            ({ reviewIds, reviewables }) =>
                onChange({ reviewIds, items: itemRefs(reviewables) }),
        ),
    ];
    return () => stops.forEach((stop) => stop());
}

function itemsOf(body: string): ItemRef[] {
    try {
        const parsed = ActionItems.safeParse(JSON.parse(body));
        return parsed.success ? itemRefs(parsed.data.reviewables) : [];
    } catch {
        return [];
    }
}

function itemRefs(pairs: (string | number)[][]): ItemRef[] {
    return pairs.flatMap(([type, id]) =>
        typeof type === "string" &&
        typeof id === "number" &&
        isReviewableType(type)
            ? [{ type, id }]
            : [],
    );
}

function reviewIdsOf(body: string): number[] | null {
    try {
        const parsed = ActionBody.safeParse(JSON.parse(body));
        const ids = parsed.success ? parsed.data.review_ids : undefined;
        return ids?.length ? ids : null;
    } catch {
        return null;
    }
}

/** Handles the page hook's `event`: its detail is JSON matching `schema`. */
function listen<S extends z.ZodMiniType>(
    event: string,
    schema: S,
    what: string,
    handle: (value: z.infer<S>) => void,
): () => void {
    const onEvent = (e: Event) => {
        try {
            handle(schema.parse(JSON.parse(String((e as CustomEvent).detail))));
        } catch (error) {
            console.error(`[bunpro-fsrs] could not read ${what}`, error);
        }
    };
    document.addEventListener(event, onEvent);
    return () => document.removeEventListener(event, onEvent);
}

/**
 * Makes Bunpro re-fetch its due counts, as when you come back to the tab.
 * Sent twice: the first may fall within 5 s of Bunpro's own fetch on focus
 * (a sync starts then too) and be ignored. A focus event, not
 * visibilitychange, so the script's own sync doesn't run again.
 */
export function refreshDueCounts(): void {
    const send = () => document.dispatchEvent(new CustomEvent(REFRESH_EVENT));
    send();
    setTimeout(send, FOCUS_THROTTLE_MS + 500);
}

export interface AnswerHandlers {
    /** An answer request is about to go out; resolves once it is marked as in flight. */
    start: (token: string, reviewId: number) => Promise<void>;
    /** Bunpro took the answer. */
    answer: (answer: BunproAnswer) => void;
    /** The request didn't go through: nothing was answered. */
    failed: (token: string) => Promise<void>;
}

export function watchAnswers(handlers: AnswerHandlers): void {
    const logged = (what: string) => (error: unknown) =>
        console.warn(`[bunpro-fsrs] ${what}`, error);
    // Acknowledged only once marked: if marking fails the page goes ahead at
    // its cap, and the answer's own save reports the storage trouble.
    listen(
        START_EVENT,
        StartDetail,
        "an answer request",
        ({ token, reviewId }) =>
            void handlers
                .start(token, reviewId)
                .then(
                    () =>
                        document.dispatchEvent(
                            new CustomEvent(ACK_EVENT, { detail: token }),
                        ),
                    logged("couldn't mark an answer as in flight"),
                ),
    );
    listen(
        FAILED_EVENT,
        FailedDetail,
        "a failed answer",
        ({ token }) =>
            void handlers
                .failed(token)
                .catch(logged("couldn't clear an answer's in-flight marker")),
    );
    listen(EVENT, Detail, "an answer", (detail) => {
        const body = AnswerBody.parse(JSON.parse(detail.body));
        // It moves the item's next review.
        queueChanged();
        handlers.answer({
            reviewId: detail.reviewId,
            token: detail.token,
            correct: body.correct,
            at: Date.now(),
        });
    });

    // Before Bunpro's app loads (@run-at document-start).
    const script = document.createElement("script");
    script.textContent = PAGE_HOOK;
    (pageHead() ?? document.documentElement).append(script);
    script.remove();
}
