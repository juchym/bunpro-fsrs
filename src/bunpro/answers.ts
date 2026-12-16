/**
 * Watches the answers Bunpro records.
 *
 * Bunpro sends one `POST /reviews/{id}/update` per final answer, when the user
 * moves on to the next item (an undone attempt is never sent). A miss sends a
 * second request from the wrap-up re-ask. Ghost and self-study reviews use
 * their own routes and are ignored here.
 *
 * The fetch wrapper runs in the page itself (an injected <script>), not in the
 * userscript sandbox: in Firefox the page can't call functions defined in the
 * sandbox. It reports answers with a DOM event whose detail is a JSON string,
 * which crosses the boundary in every userscript manager.
 */
import * as z from "@/schema";
import { readReview, ReviewRecord, type ReviewState } from "./items";
import { pageHead } from "@/util";

const EVENT = "bunpro-fsrs:answer";
const LESSON_EVENT = "bunpro-fsrs:lessons";
const PENDING_EVENT = "bunpro-fsrs:pending-reviews";
const REFRESH_EVENT = "bunpro-fsrs:refresh-due";
/** Bunpro re-fetches its due counts on focus at most once per 5 s (SWR's focusThrottleInterval). */
const FOCUS_THROTTLE_MS = 5000;

/** Runs in the page. Plain JavaScript source with no imports. */
const PAGE_HOOK = `(() => {
    if (window.__bunproFsrsHook) return;
    window.__bunproFsrsHook = true;
    // Bunpro re-fetches its due counts (review button, badge) on window focus.
    document.addEventListener(${JSON.stringify(REFRESH_EVENT)}, () => window.dispatchEvent(new Event("focus")));
    const pageFetch = window.fetch;
    const ANSWER = /^https:\\/\\/api\\.bunpro\\.jp\\/api\\/frontend\\/reviews\\/(\\d+)\\/update(?:\\?|$)/;
    const LESSON = /^https:\\/\\/api\\.bunpro\\.jp\\/api\\/frontend\\/learn\\/quiz(?:\\?|$)/;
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
    window.fetch = async function (input, init) {
        const response = await pageFetch.apply(this, arguments);
        try {
            const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            const method = (init && init.method) || (input instanceof Request ? input.method : "GET");
            if (LESSON.test(url) && response.ok && method.toUpperCase() === "POST") {
                reportLessons(response).catch((error) => console.error("[bunpro-fsrs] lesson hook", error));
            }
            if (PENDING.test(url) && response.ok && method.toUpperCase() === "GET") {
                reportPending(response).catch((error) => console.error("[bunpro-fsrs] pending reviews hook", error));
            }
            const match = ANSWER.exec(url);
            if (match && response.ok && method.toUpperCase() === "POST" && init && typeof init.body === "string") {
                document.dispatchEvent(new CustomEvent(${JSON.stringify(EVENT)}, {
                    detail: JSON.stringify({ reviewId: Number(match[1]), body: init.body }),
                }));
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
});

const AnswerBody = z.object({ correct: z.boolean() });

export interface BunproAnswer {
    reviewId: number;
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

/** Handles the page hook's `event`: its detail is JSON matching `schema`. */
function listen<S extends z.ZodMiniType>(
    event: string,
    schema: S,
    what: string,
    handle: (value: z.infer<S>) => void,
): void {
    document.addEventListener(event, (e) => {
        try {
            handle(schema.parse(JSON.parse(String((e as CustomEvent).detail))));
        } catch (error) {
            console.error(`[bunpro-fsrs] could not read ${what}`, error);
        }
    });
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

export function watchAnswers(onAnswer: (answer: BunproAnswer) => void): void {
    listen(EVENT, Detail, "an answer", (detail) => {
        const body = AnswerBody.parse(JSON.parse(detail.body));
        onAnswer({
            reviewId: detail.reviewId,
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
