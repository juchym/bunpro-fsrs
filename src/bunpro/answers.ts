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
 * announces it and waits for the script to mark it as in flight and
 * acknowledge; after the reply it reports the answer, or that the request
 * failed, under the same token. The hook that sees the page's requests is in
 * shim.ts; this module is the script's side of it.
 */
import * as z from "@/schema";
import { queueChanged, sessionHoldSeconds } from "@/storage";
import {
    readReview,
    ReviewRecord,
    type ItemRef,
    type ReviewState,
} from "./items";
import { isReviewableType } from "./reviews";
import {
    ACK_EVENT,
    ACTION_EVENT,
    DUE_ACK_EVENT,
    DUE_START_EVENT,
    EVENT,
    FAILED_EVENT,
    HYDRATED_EVENT,
    installShim,
    LESSON_EVENT,
    PENDING_EVENT,
    REFRESH_EVENT,
    SESSION_ACK_EVENT,
    SESSION_START_EVENT,
    START_EVENT,
} from "./shim";

/** Bunpro re-fetches its due counts on focus at most once per 5 s (SWR's focusThrottleInterval). */
const FOCUS_THROTTLE_MS = 5000;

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
 * The page holds the start of a review session (`GET /reviews/quiz_index`) and
 * announces it; `reconcile` runs, and the page is let go once it settles. A
 * failure is only logged: the session then starts as it would without us.
 */
export function watchSessionStart(reconcile: () => Promise<void>): void {
    listen(
        SESSION_START_EVENT,
        FailedDetail,
        "a review session start",
        ({ token }) =>
            void reconcile()
                .catch((error: unknown) =>
                    console.warn(
                        "[bunpro-fsrs] couldn't check the due items before a session",
                        error,
                    ),
                )
                .then(() =>
                    document.dispatchEvent(
                        new CustomEvent(SESSION_ACK_EVENT, { detail: token }),
                    ),
                ),
    );
}

/**
 * The page holds its reads of the due counts (`GET /user/due`, `GET
 * /user/queue`) and announces each; `settled` resolves once no sync is
 * running, and the page is let go then. A failure is only logged: the page
 * then reads the counts as it would without us.
 */
export function watchDueReads(settled: () => Promise<void>): void {
    listen(
        DUE_START_EVENT,
        FailedDetail,
        "a due count read",
        ({ token }) =>
            void settled()
                .catch((error: unknown) =>
                    console.warn(
                        "[bunpro-fsrs] couldn't wait for the sync before a due count read",
                        error,
                    ),
                )
                .then(() =>
                    document.dispatchEvent(
                        new CustomEvent(DUE_ACK_EVENT, { detail: token }),
                    ),
                ),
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

    installShim(sessionHoldSeconds.load() * 1000);
}
