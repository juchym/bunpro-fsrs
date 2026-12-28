/**
 * What the script reads from Bunpro's page: answers and lesson quizzes through
 * the fetch hook it injects (run here in a sandbox with a fake page fetch), and
 * lesson-quiz misses from the quiz's metadata element.
 */
import { setMaxListeners } from "node:events";
import vm from "node:vm";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetWorld, world } from "./fakes/world";

const NOW = new Date(2026, 11, 13, 10, 0).getTime();
// Every page() adds its listeners to the one document.
setMaxListeners(0, document);
const API = "https://api.bunpro.jp/api/frontend";

// The one document keeps the listeners of every page() before: they would
// acknowledge announcements meant for the page under test.
const listening: [string, EventListenerOrEventListenerObject][] = [];

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    resetWorld();
    vi.resetModules();
    const add = document.addEventListener.bind(document);
    vi.spyOn(document, "addEventListener").mockImplementation(
        (type, listener, options) => {
            listening.push([type, listener]);
            add(type, listener, options);
        },
    );
});
afterEach(() => {
    for (const [type, listener] of listening.splice(0))
        document.removeEventListener(type, listener);
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

type Fetch = (input: unknown, init?: RequestInit) => Promise<Response>;

/**
 * Runs watchAnswers (and watchLessons), then the hook it injects in a page
 * whose fetch answers with `reply`. Returns the page's fetch and what the
 * script heard.
 */
async function page(
    reply: (url: string) => Response = () => new Response("{}"),
    start: (token: string, reviewId: number) => Promise<void> = () =>
        Promise.resolve(),
    end: () => Promise<void> = () => Promise.resolve(),
    // How the script settles a session start; null: nothing listens.
    session: (() => Promise<void>) | null = () => Promise.resolve(),
    // How the script settles a read of the due counts; null: nothing listens.
    dueRead: (() => Promise<void>) | null = () => Promise.resolve(),
) {
    const scripts: { textContent: string; remove: () => void }[] = [];
    Object.assign(document, {
        createElement: () => ({ textContent: "", remove: () => undefined }),
        documentElement: {
            append: (s: (typeof scripts)[number]) => scripts.push(s),
        },
    });
    const answers = await import("@/bunpro/answers");
    const heard: unknown[] = [];
    const lessons: unknown[] = [];
    const pending: unknown[] = [];
    const started: { token: string; reviewId: number }[] = [];
    const failed: string[] = [];
    const actions: (number[] | null)[] = [];
    const reads: number[][] = [];
    answers.watchAnswers({
        start: (token, reviewId) => {
            started.push({ token, reviewId });
            return start(token, reviewId);
        },
        answer: (a) => heard.push(a),
        failed: (token) => {
            failed.push(token);
            return end();
        },
    });
    if (session) answers.watchSessionStart(session);
    if (dueRead) answers.watchDueReads(dueRead);
    answers.watchReviewActions((ids) => actions.push(ids));
    answers.watchPageReads((ids) => reads.push(ids));
    answers.watchPendingReviews((reviews) => pending.push(reviews));
    answers.watchLessons((items) => lessons.push(items));
    Reflect.deleteProperty(document, "createElement");
    Reflect.deleteProperty(document, "documentElement");

    const win = new EventTarget() as EventTarget & { fetch: Fetch };
    win.fetch = (input) =>
        Promise.resolve(
            reply(typeof input === "string" ? input : String(input)),
        );
    const code = scripts.at(0)?.textContent ?? "";
    const context = vm.createContext({
        window: win,
        document,
        setTimeout,
        clearTimeout,
        CustomEvent,
        Event,
        Date,
        Request,
        URL,
        console,
    });
    vm.runInContext(code, context);
    return {
        win,
        heard,
        started,
        failed,
        actions,
        reads,
        lessons,
        pending,
        answers,
        run: (): void => {
            vm.runInContext(code, context);
        },
    };
}

/** Lets the hook's promises and events settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the answer hook", () => {
    it("reports each answer Bunpro takes", async () => {
        const { win, heard } = await page();
        await win.fetch(`${API}/reviews/5/update`, {
            method: "post",
            body: JSON.stringify({ correct: true }),
        });
        await win.fetch(`${API}/reviews/6/update?x=1`, {
            method: "POST",
            body: JSON.stringify({ correct: false }),
        });
        expect(heard).toMatchObject([
            { reviewId: 5, correct: true, at: NOW },
            { reviewId: 6, correct: false, at: NOW },
        ]);
    });

    it("makes the next quick check read the review queue again", async () => {
        const { win } = await page();
        world().gm.set("queueLastRead", NOW);
        await win.fetch(`${API}/reviews/5/update`, {
            method: "POST",
            body: JSON.stringify({ correct: true }),
        });
        expect(world().gm.get("queueLastRead")).toBe(0);
    });

    it("reads the URL from a Request or URL", async () => {
        const { win, heard } = await page();
        const body = JSON.stringify({ correct: true });
        await win.fetch(
            new Request(`${API}/reviews/7/update`, { method: "POST", body }),
            {
                method: "POST",
                body,
            },
        );
        await win.fetch(new URL(`${API}/reviews/8/update`), {
            method: "POST",
            body,
        });
        expect(heard).toMatchObject([{ reviewId: 7 }, { reviewId: 8 }]);
    });

    it("ignores other requests, failed ones, and ones without a text body", async () => {
        const { win, heard } = await page(
            (url) =>
                new Response("{}", { status: url.includes("/9/") ? 500 : 200 }),
        );
        const body = JSON.stringify({ correct: true });
        await win.fetch(`${API}/reviews/5/update`); // GET
        await win.fetch(`${API}/reviews/5/updates`, { method: "POST", body });
        await win.fetch(`${API}/reviews/9/update`, { method: "POST", body });
        await win.fetch(`${API}/reviews/5/update`, { method: "POST" });
        await win.fetch(
            new Request(`${API}/reviews/5/update`, { method: "POST", body }),
        );
        expect(heard).toEqual([]);
    });

    it("hooks fetch once, however often it's injected", async () => {
        const { win, heard, run } = await page();
        const hooked = win.fetch;
        run();
        expect(win.fetch).toBe(hooked);
        await win.fetch(`${API}/reviews/5/update`, {
            method: "POST",
            body: JSON.stringify({ correct: true }),
        });
        expect(heard).toHaveLength(1);
    });

    it("passes the page's request through when the hook itself fails", async () => {
        const error = vi.spyOn(console, "error").mockImplementation(() => {});
        const { win, heard } = await page();
        const res = await win.fetch(`${API}/reviews/5/update`, {
            method: 5 as unknown as string,
        });
        expect(res.ok).toBe(true);
        expect(heard).toEqual([]);
        expect(error).toHaveBeenCalledWith(
            "[bunpro-fsrs] answer hook",
            expect.objectContaining({
                message: "method.toUpperCase is not a function",
            }),
        );
    });

    it("logs an answer event it can't read", async () => {
        const error = vi.spyOn(console, "error").mockImplementation(() => {});
        const { heard } = await page();
        document.dispatchEvent(
            new CustomEvent("bunpro-fsrs:answer", {
                detail: JSON.stringify({ reviewId: 5, body: "{}", token: "a" }),
            }),
        );
        expect(heard).toEqual([]);
        expect(error).toHaveBeenCalledWith(
            "[bunpro-fsrs] could not read an answer",
            expect.anything(),
        );
    });

    it("appends to <head> once the page has one", async () => {
        const appended: unknown[] = [];
        Object.assign(document, {
            createElement: () => ({ textContent: "", remove: () => undefined }),
            head: { append: (s: unknown) => appended.push(s) },
        });
        const { watchAnswers } = await import("@/bunpro/answers");
        watchAnswers({
            start: () => Promise.resolve(),
            answer: () => undefined,
            failed: () => Promise.resolve(),
        });
        Reflect.deleteProperty(document, "createElement");
        Reflect.deleteProperty(document, "head");
        expect(appended).toHaveLength(1);
    });
});

describe("announcing an answer request", () => {
    const body = JSON.stringify({ correct: true });
    const post = { method: "POST", body };
    const slow = () => new Promise<void>(() => undefined);

    it("marks the request before it goes out, and reports the answer under the same token", async () => {
        let startedBefore = -1;
        const { win, heard, started } = await page(() => {
            startedBefore = started.length;
            return new Response("{}");
        });
        await win.fetch(`${API}/reviews/5/update`, post);
        expect(startedBefore).toBe(1);
        expect(started).toMatchObject([{ reviewId: 5 }]);
        expect(heard).toMatchObject([
            { reviewId: 5, token: started[0]?.token },
        ]);
    });

    it("waits for the acknowledgement of that request only", async () => {
        vi.useFakeTimers({
            toFake: ["Date", "setTimeout", "clearTimeout"],
            now: NOW,
        });
        let release = () => {};
        const { win, started } = await page(
            () => new Response("{}"),
            () => new Promise<void>((resolve) => (release = resolve)),
        );
        document.dispatchEvent(
            new CustomEvent("bunpro-fsrs:answer-ack", { detail: "other" }),
        );
        let answered = false as boolean;
        void win
            .fetch(`${API}/reviews/5/update`, post)
            .then(() => (answered = true));
        await vi.advanceTimersByTimeAsync(10);
        expect(started).toHaveLength(1);
        expect(answered).toBe(false);
        release();
        await vi.advanceTimersByTimeAsync(10);
        expect(answered).toBe(true);
    });

    it("sends the request after 1 s without an acknowledgement", async () => {
        vi.useFakeTimers({
            toFake: ["Date", "setTimeout", "clearTimeout"],
            now: NOW,
        });
        let sent = false as boolean;
        const { win } = await page(() => {
            sent = true;
            return new Response("{}");
        }, slow);
        void win.fetch(`${API}/reviews/5/update`, post);
        await vi.advanceTimersByTimeAsync(999);
        expect(sent).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(sent).toBe(true);
    });

    it("sends it after 1 s when the script can't mark it, and says so in the console", async () => {
        vi.useFakeTimers({
            toFake: ["Date", "setTimeout", "clearTimeout"],
            now: NOW,
        });
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const { win, heard } = await page(
            () => new Response("{}"),
            () => Promise.reject(new Error("no storage")),
        );
        const answered = win.fetch(`${API}/reviews/5/update`, post);
        await vi.advanceTimersByTimeAsync(1000);
        await answered;
        expect(heard).toHaveLength(1);
        expect(warn).toHaveBeenCalledWith(
            "[bunpro-fsrs] couldn't mark an answer as in flight",
            expect.any(Error),
        );
    });

    it("gives each request its own token", async () => {
        const { win, started, heard } = await page();
        await Promise.all([
            win.fetch(`${API}/reviews/5/update`, post),
            win.fetch(`${API}/reviews/5/update`, post),
        ]);
        expect(new Set(started.map((s) => s.token)).size).toBe(2);
        expect(heard.map((a) => (a as { token: string }).token).sort()).toEqual(
            started.map((s) => s.token).sort(),
        );
    });

    it("announces nothing for other requests", async () => {
        const { win, started } = await page();
        await win.fetch(`${API}/reviews/5/update`); // GET
        await win.fetch(`${API}/reviews/5/update`, { method: "POST" }); // no text body
        await win.fetch(`${API}/learn/quiz`, post);
        expect(started).toEqual([]);
    });

    it("reports a request Bunpro refused as failed, and still gives the response", async () => {
        const { win, started, failed, heard } = await page(
            () => new Response("{}", { status: 500 }),
        );
        const response = await win.fetch(`${API}/reviews/5/update`, post);
        expect(response.status).toBe(500);
        expect(failed).toEqual([started[0]?.token]);
        expect(heard).toEqual([]);
    });

    it("reports a request that threw as failed, and throws the same error", async () => {
        const boom = new Error("offline");
        const { win, started, failed, heard } = await page(() => {
            throw boom;
        });
        await expect(win.fetch(`${API}/reviews/5/update`, post)).rejects.toBe(
            boom,
        );
        expect(failed).toEqual([started[0]?.token]);
        expect(heard).toEqual([]);
    });

    it("lets other requests that throw pass the error on, reporting nothing", async () => {
        const boom = new Error("offline");
        const { win, failed } = await page(() => {
            throw boom;
        });
        await expect(win.fetch(`${API}/learn/quiz`, post)).rejects.toBe(boom);
        expect(failed).toEqual([]);
    });

    it("logs a failed-request event it can't read, and an unreadable start", async () => {
        const error = vi.spyOn(console, "error").mockImplementation(() => {});
        await page();
        document.dispatchEvent(
            new CustomEvent("bunpro-fsrs:answer-failed", { detail: "{}" }),
        );
        document.dispatchEvent(
            new CustomEvent("bunpro-fsrs:answer-start", { detail: "{}" }),
        );
        expect(error).toHaveBeenCalledWith(
            "[bunpro-fsrs] could not read a failed answer",
            expect.anything(),
        );
        expect(error).toHaveBeenCalledWith(
            "[bunpro-fsrs] could not read an answer request",
            expect.anything(),
        );
    });

    it("logs when it can't clear the marker of a failed request", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const { win, failed } = await page(
            () => new Response("{}", { status: 500 }),
            undefined,
            () => Promise.reject(new Error("no storage")),
        );
        await win.fetch(`${API}/reviews/5/update`, post);
        await settle();
        expect(failed).toHaveLength(1);
        expect(warn).toHaveBeenCalledWith(
            "[bunpro-fsrs] couldn't clear an answer's in-flight marker",
            expect.any(Error),
        );
    });
});

describe("lesson quizzes", () => {
    const quiz = {
        pending_attempt: [
            {
                data: {
                    id: "40",
                    attributes: {
                        reviewable_type: "GrammarPoint",
                        reviewable_id: 994,
                    },
                },
                included: [
                    { type: "study_question", attributes: {} },
                    {
                        type: "grammar_point",
                        attributes: { title: "を機に", slug: "を機に" },
                    },
                ],
            },
            { data: { id: "41" }, included: [] }, // no attributes: skipped
            {
                data: {
                    id: "42",
                    attributes: { reviewable_type: "Vocab", reviewable_id: 1 },
                },
            }, // no item: skipped
        ],
    };

    it("reports the items of each lesson quiz Bunpro loads", async () => {
        const { win, lessons } = await page(
            (url) =>
                new Response(
                    url.includes("/learn/quiz") ? JSON.stringify(quiz) : "{}",
                ),
        );
        await win.fetch(`${API}/learn/quiz`, { method: "POST" });
        await win.fetch(`${API}/learn/quiz`); // GET: not a new quiz
        await settle();
        expect(lessons).toEqual([
            [
                {
                    reviewId: 40,
                    type: "GrammarPoint",
                    id: 994,
                    title: "を機に",
                    slug: "を機に",
                },
            ],
        ]);
    });

    it("reports none for a quiz reply without items", async () => {
        const { win, lessons } = await page(() => new Response("null"));
        await win.fetch(`${API}/learn/quiz?page=1`, { method: "POST" });
        await settle();
        expect(lessons).toEqual([[]]);
    });

    it("logs a quiz reply it can't read", async () => {
        const error = vi.spyOn(console, "error").mockImplementation(() => {});
        const { win, lessons } = await page(() => new Response("not json"));
        await win.fetch(`${API}/learn/quiz`, { method: "POST" });
        await settle();
        expect(lessons).toEqual([]);
        expect(error).toHaveBeenCalledWith(
            "[bunpro-fsrs] lesson hook",
            expect.any(SyntaxError),
        );
    });
});

describe("changes made to reviews on the page", () => {
    const ACTION = `${API}/reviews/update_via_action_type`;
    const patch = (body: string) => ({ method: "PATCH", body });
    const reset = JSON.stringify({
        action_type: "reset",
        deck_id: null,
        review_ids: [63066856, 7],
        reviewables: [["Vocab", 1030]],
    });

    it("reports the review IDs of a change Bunpro took", async () => {
        const { win, actions } = await page();
        await win.fetch(ACTION, patch(reset));
        await win.fetch(`${API}/reviews/5/update_via_action_type?x=1`, {
            method: "patch",
            body: JSON.stringify({
                action_type: "set_streak",
                review_ids: [5],
            }),
        });
        expect(actions).toEqual([[63066856, 7], [5]]);
    });

    it("makes the next quick check read the review queue again", async () => {
        const { win } = await page();
        world().gm.set("queueLastRead", NOW);
        await win.fetch(ACTION, patch(reset));
        expect(world().gm.get("queueLastRead")).toBe(0);
    });

    it("reports none for a body without review IDs, or that isn't readable", async () => {
        const { win, actions } = await page();
        await win.fetch(ACTION, patch(JSON.stringify({ action_type: "x" })));
        await win.fetch(
            ACTION,
            patch(JSON.stringify({ action_type: "x", review_ids: [] })),
        );
        await win.fetch(ACTION, patch(JSON.stringify({ review_ids: [1] })));
        await win.fetch(ACTION, patch("not json"));
        expect(actions).toEqual([null, null, null, null]);
    });

    it("ignores failed requests, other methods and URLs, and bodies that aren't text", async () => {
        const { win, actions } = await page(
            (url) =>
                new Response("{}", { status: url.includes("/9/") ? 500 : 200 }),
        );
        await win.fetch(
            `${API}/reviews/9/update_via_action_type`,
            patch(reset),
        );
        await win.fetch(ACTION, { method: "POST", body: reset });
        await win.fetch(ACTION); // GET
        await win.fetch(`${API}/reviews/update_via_action_types`, patch(reset));
        await win.fetch(`${API}/decks/update_via_action_type`, patch(reset));
        await win.fetch(ACTION, { method: "PATCH" });
        expect(actions).toEqual([]);
    });

    it("passes the page's request through when the hook fails", async () => {
        const error = vi.spyOn(console, "error").mockImplementation(() => {});
        const { win, actions } = await page();
        const res = await win.fetch(ACTION, {
            method: "PATCH",
            get body(): string {
                throw new Error("unreadable");
            },
        });
        expect(res.ok).toBe(true);
        expect(actions).toEqual([]);
        expect(error).toHaveBeenCalled();
    });

    it("logs an action event it can't read", async () => {
        const error = vi.spyOn(console, "error").mockImplementation(() => {});
        const { actions } = await page();
        document.dispatchEvent(
            new CustomEvent("bunpro-fsrs:review-action", { detail: "{}" }),
        );
        expect(actions).toEqual([]);
        expect(error).toHaveBeenCalledWith(
            "[bunpro-fsrs] could not read a review action",
            expect.anything(),
        );
    });
});

describe("the page's own reads of items", () => {
    const READ = `${API}/reviews/hydrate_reviewables`;
    const post = (
        body = JSON.stringify({ reviewables: [["Vocab", 53993]] }),
    ) => ({
        method: "POST",
        body,
    });
    const reply = (...entries: { id: string; complete: boolean }[]) =>
        new Response(
            JSON.stringify({
                data: entries.map(({ id, complete }) => ({
                    id,
                    type: "review",
                    attributes: { complete },
                })),
            }),
        );

    it("reports the reviews in the reply, removed ones too", async () => {
        const { win, reads } = await page(() =>
            reply(
                { id: "57125861", complete: true },
                { id: "57125862", complete: false },
            ),
        );
        await win.fetch(READ, post());
        await win.fetch(`${READ}?x=1`, post());
        await settle();
        expect(reads).toEqual([
            [57125861, 57125862],
            [57125861, 57125862],
        ]);
    });

    it("reports nothing for a reply with no reviews", async () => {
        const { win, reads } = await page(() => reply());
        await win.fetch(READ, post());
        await settle();
        expect(reads).toEqual([]);
    });

    it("ignores bookmarks, other methods, failed replies and bodies that aren't text", async () => {
        const { win, reads } = await page(() =>
            reply({ id: "1", complete: true }),
        );
        await win.fetch(`${API}/bookmarks/hydrate_reviewables`, post());
        await win.fetch(`${API}/reviews/hydrate_reviewables_x`, post());
        await win.fetch(READ); // GET
        await win.fetch(READ, { method: "POST" });
        await settle();
        expect(reads).toEqual([]);
        const failing = await page(() => new Response("{}", { status: 500 }));
        await failing.win.fetch(READ, post());
        await settle();
        expect(failing.reads).toEqual([]);
    });

    it("logs a reply or request it can't read, and the page gets its reply", async () => {
        const error = vi.spyOn(console, "error").mockImplementation(() => {});
        const { win, reads } = await page(() => new Response("not json"));
        const res = await win.fetch(READ, post());
        expect(await res.text()).toBe("not json");
        const other = await page(() => reply({ id: "1", complete: true }));
        await other.win.fetch(READ, post("not json"));
        await settle();
        expect(reads).toEqual([]);
        expect(other.reads).toEqual([]);
        expect(error).toHaveBeenCalledTimes(2);
    });

    describe("after the script's own focus nudge", () => {
        const nudge = (answers: { refreshDueCounts: () => void }) => {
            answers.refreshDueCounts();
        };

        it("are not checked within the window, but still reach the panel", async () => {
            const { win, reads, answers } = await page(() =>
                reply({ id: "1", complete: true }),
            );
            const changes: boolean[] = [];
            const stop = answers.watchPageChanges(() => changes.push(true));
            nudge(answers);
            vi.setSystemTime(NOW + 1999);
            await win.fetch(READ, post());
            await settle();
            expect(reads).toEqual([]);
            expect(changes).toEqual([true]);
            stop();
        });

        it("are checked once the window has passed", async () => {
            const { win, reads, answers } = await page(() =>
                reply({ id: "1", complete: true }),
            );
            nudge(answers);
            vi.setSystemTime(NOW + 2001);
            await win.fetch(READ, post());
            await settle();
            expect(reads).toEqual([[1]]);
        });

        it("are skipped after the second nudge too", async () => {
            vi.useFakeTimers({ toFake: ["Date", "setTimeout"], now: NOW });
            const { win, reads, answers } = await page(() =>
                reply({ id: "1", complete: true }),
            );
            nudge(answers);
            vi.advanceTimersByTime(5500);
            vi.setSystemTime(NOW + 5500 + 1000);
            await win.fetch(READ, post());
            await vi.advanceTimersByTimeAsync(0);
            expect(reads).toEqual([]);
        });

        it("don't hide a real focus", async () => {
            const { win, reads } = await page(() =>
                reply({ id: "1", complete: true }),
            );
            win.dispatchEvent(new Event("focus"));
            await win.fetch(READ, post());
            await settle();
            expect(reads).toEqual([[1]]);
        });
    });

    it("logs a page read event it can't read", async () => {
        const error = vi.spyOn(console, "error").mockImplementation(() => {});
        const { reads } = await page();
        document.dispatchEvent(
            new CustomEvent("bunpro-fsrs:reviews-read", { detail: "{}" }),
        );
        expect(reads).toEqual([]);
        expect(error).toHaveBeenCalledWith(
            "[bunpro-fsrs] could not read a page read",
            expect.anything(),
        );
    });
});

describe("the reviews of a review page", () => {
    const record = (id: string, extra: Record<string, unknown> = {}) => ({
        data: {
            id,
            attributes: {
                id: Number(id),
                reviewable_type: "Vocab",
                reviewable_id: 1030,
                streak: 5,
                next_review: "2026-12-16T07:47:47.138Z",
                complete: true,
                times_studied: 2,
                accuracy: 50,
                review_misses: 2,
                updated_at: "2026-12-16T07:49:41.789Z",
                ...extra,
            },
        },
        included: [{ type: "vocab", attributes: { title: "銀行" } }],
    });
    const index = {
        review_session_id: 1,
        pending_wrapup: [record("10")],
        pending_attempt: [record("11", { review_misses: 0 })],
    };
    const reply = (url: string) =>
        new Response(
            url.includes("/reviews/quiz_index") ? JSON.stringify(index) : "{}",
        );
    const state = (id: number, pendingMisses: number) => ({
        id,
        item: { type: "Vocab", id: 1030 },
        streak: 5,
        nextReview: "2026-12-16T07:47:47.138Z",
        timesStudied: 2,
        accuracy: 50,
        recurringMastered: false,
        updatedAt: Date.parse("2026-12-16T07:49:41.789Z"),
        startedAt: null,
        pendingMisses,
        fsrs: false,
    });

    it("reports the waiting and mid-attempt records of quiz_index, with or without a query", async () => {
        const { win, pending } = await page(reply);
        await win.fetch(`${API}/reviews/quiz_index`);
        await win.fetch(`${API}/reviews/quiz_index?only_review=Vocab`);
        await settle();
        const both = [state(10, 2), state(11, 0)];
        expect(pending).toEqual([both, both]);
    });

    it("reports only the records, and skips ones that aren't a review", async () => {
        const other = record("12", { reviewable_type: "Sentence" });
        const { win, pending } = await page(
            () =>
                new Response(
                    JSON.stringify({
                        pending_wrapup: [other, { included: [] }],
                        pending_attempt: [record("13", { complete: false })],
                    }),
                ),
        );
        await win.fetch(`${API}/reviews/quiz_index`);
        await settle();
        expect(pending).toEqual([[]]);
    });

    it("ignores other requests and failed replies", async () => {
        const { win, pending } = await page(reply);
        await win.fetch(`${API}/reviews/quiz_index`, { method: "POST" });
        await win.fetch(`${API}/reviews/123/update`);
        await win.fetch(`${API}/ghost_reviews/quiz_index`);
        await win.fetch(`${API}/learn/quiz`);
        await win.fetch(`${API}/reviews/quiz_index/more`);
        await settle();
        expect(pending).toEqual([]);
        const failed = await page(
            () => new Response(JSON.stringify(index), { status: 500 }),
        );
        await failed.win.fetch(`${API}/reviews/quiz_index`);
        await settle();
        expect(failed.pending).toEqual([]);
    });

    it("reports none for a reply without the lists", async () => {
        const { win, pending } = await page(() => new Response("null"));
        await win.fetch(`${API}/reviews/quiz_index`);
        await settle();
        expect(pending).toEqual([[]]);
    });

    it("logs a reply it can't read and passes the response through", async () => {
        const error = vi.spyOn(console, "error").mockImplementation(() => {});
        const { win, pending } = await page(() => new Response("not json"));
        const response = await win.fetch(`${API}/reviews/quiz_index`);
        await settle();
        expect(await response.text()).toBe("not json");
        expect(pending).toEqual([]);
        expect(error).toHaveBeenCalledWith(
            "[bunpro-fsrs] pending reviews hook",
            expect.any(SyntaxError),
        );
    });

    it("logs records it can't read", async () => {
        const error = vi.spyOn(console, "error").mockImplementation(() => {});
        const { win, pending } = await page(
            () =>
                new Response(
                    JSON.stringify({
                        pending_wrapup: [record("14", { streak: "x" })],
                    }),
                ),
        );
        await win.fetch(`${API}/reviews/quiz_index`);
        await settle();
        expect(pending).toEqual([]);
        expect(error).toHaveBeenCalledWith(
            "[bunpro-fsrs] could not read pending reviews",
            expect.anything(),
        );
    });
});

describe("holding the start of a review session", () => {
    const timers = () =>
        vi.useFakeTimers({
            toFake: ["Date", "setTimeout", "clearTimeout"],
            now: NOW,
        });
    const quizIndex = `${API}/reviews/quiz_index`;
    const slow = () => new Promise<void>(() => undefined);

    it("sends the request only once the script has settled, and at once then", async () => {
        timers();
        const order: string[] = [];
        let release = () => {};
        const { win } = await page(
            () => {
                order.push("request");
                return new Response("{}");
            },
            undefined,
            undefined,
            () => {
                order.push("check");
                return new Promise<void>((resolve) => (release = resolve));
            },
        );
        const answered = win.fetch(quizIndex);
        await vi.advanceTimersByTimeAsync(4000);
        expect(order).toEqual(["check"]);
        release();
        await answered;
        // Not the 5 s timeout: the acknowledgement let it go.
        expect(order).toEqual(["check", "request"]);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("holds a request with a query too", async () => {
        timers();
        let sent = false as boolean;
        const { win } = await page(
            () => {
                sent = true;
                return new Response("{}");
            },
            undefined,
            undefined,
            slow,
        );
        void win.fetch(`${quizIndex}?only_review=Vocab`);
        await vi.advanceTimersByTimeAsync(100);
        expect(sent).toBe(false);
    });

    it("sends the request after 5 s when the script takes longer", async () => {
        timers();
        let sent = false as boolean;
        const { win } = await page(
            () => {
                sent = true;
                return new Response("{}");
            },
            undefined,
            undefined,
            slow,
        );
        void win.fetch(quizIndex);
        await vi.advanceTimersByTimeAsync(4999);
        expect(sent).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(sent).toBe(true);
    });

    it("sends the request after 5 s when nothing listens", async () => {
        timers();
        let sent = false as boolean;
        const { win } = await page(
            () => {
                sent = true;
                return new Response("{}");
            },
            undefined,
            undefined,
            null,
        );
        void win.fetch(quizIndex);
        await vi.advanceTimersByTimeAsync(4999);
        expect(sent).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(sent).toBe(true);
    });

    it("lets the request go at once when the check fails, and says so in the console", async () => {
        timers();
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const { win } = await page(undefined, undefined, undefined, () =>
            Promise.reject(new Error("Anki isn't running")),
        );
        await win.fetch(quizIndex);
        expect(warn).toHaveBeenCalledWith(
            "[bunpro-fsrs] couldn't check the due items before a session",
            expect.any(Error),
        );
    });

    it("hands the page's reply on unchanged and still reports it", async () => {
        const { win, pending } = await page(() => new Response("null"));
        const response = await win.fetch(quizIndex);
        await settle();
        expect(await response.text()).toBe("null");
        expect(pending).toEqual([[]]);
    });

    describe("with the limit set", () => {
        /** A page loaded with the setting at `seconds`; `sent`: the URLs out. */
        async function heldPage(
            seconds: number,
            session: () => Promise<void> = slow,
        ) {
            timers();
            world().gm.set("sessionHoldSeconds", seconds);
            const sent: string[] = [];
            const loaded = await page(
                (url) => {
                    sent.push(url);
                    return new Response("{}");
                },
                slow,
                undefined,
                session,
                slow,
            );
            return { ...loaded, sent };
        }

        it("sends the request at that limit and not before", async () => {
            const { win, sent } = await heldPage(12);
            void win.fetch(quizIndex);
            await vi.advanceTimersByTimeAsync(11_999);
            expect(sent).toEqual([]);
            await vi.advanceTimersByTimeAsync(1);
            expect(sent).toEqual([quizIndex]);
        });

        it("waits as long as a timer can at a setting past that", async () => {
            const { win, sent } = await heldPage(Number.MAX_SAFE_INTEGER);
            void win.fetch(quizIndex);
            await vi.advanceTimersByTimeAsync(2 ** 31 - 2);
            expect(sent).toEqual([]);
            await vi.advanceTimersByTimeAsync(1);
            expect(sent).toEqual([quizIndex]);
        });

        it("doesn't wait at 0, but still starts the check", async () => {
            const check = vi.fn(slow);
            const { win, sent } = await heldPage(0, check);
            void win.fetch(quizIndex);
            await vi.advanceTimersByTimeAsync(0);
            expect(sent).toEqual([quizIndex]);
            expect(check).toHaveBeenCalledOnce();
        });

        it("still lets go as soon as the script has settled", async () => {
            let release = () => {};
            const { win, sent } = await heldPage(
                30,
                () => new Promise<void>((resolve) => (release = resolve)),
            );
            const answered = win.fetch(quizIndex);
            await vi.advanceTimersByTimeAsync(20_000);
            expect(sent).toEqual([]);
            release();
            await answered;
            expect(sent).toEqual([quizIndex]);
        });

        it("reads it once, when the page loads", async () => {
            const { win, sent } = await heldPage(2);
            world().gm.set("sessionHoldSeconds", 60);
            void win.fetch(quizIndex);
            await vi.advanceTimersByTimeAsync(2000);
            expect(sent).toEqual([quizIndex]);
        });

        it("leaves the holds of due counts and answers as they are", async () => {
            const { win, sent } = await heldPage(60);
            const due = `${API}/user/due`;
            const answer = `${API}/reviews/123/update`;
            void win.fetch(due);
            void win.fetch(answer, {
                method: "POST",
                body: JSON.stringify({ correct: true }),
            });
            await vi.advanceTimersByTimeAsync(999);
            expect(sent).toEqual([]);
            await vi.advanceTimersByTimeAsync(1);
            expect(sent).toEqual([answer]);
            await vi.advanceTimersByTimeAsync(1999);
            expect(sent).toEqual([answer]);
            await vi.advanceTimersByTimeAsync(1);
            expect(sent).toEqual([answer, due]);
        });
    });

    it("doesn't hold other requests", async () => {
        timers();
        const { win } = await page(undefined, undefined, undefined, slow);
        await win.fetch(`${API}/learn/quiz`, { method: "POST" });
        await win.fetch(`${API}/reviews/quiz_index`, { method: "POST" });
        await win.fetch(`${API}/ghost_reviews/quiz_index`);
    });
});

describe("Bunpro's due counts", () => {
    it("refresh as on coming back to the tab, twice", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout"], now: NOW });
        const { win, answers } = await page();
        let focus = 0;
        win.addEventListener("focus", () => focus++);
        answers.refreshDueCounts();
        expect(focus).toBe(1);
        vi.advanceTimersByTime(5500);
        expect(focus).toBe(2);
    });
});

describe("lesson quiz misses", () => {
    type Attrs = Record<string, string>;
    let observe: (records: { type: string; target?: unknown }[]) => void = () =>
        undefined;
    let current: {
        id: string;
        getAttribute: (n: string) => string | null;
    } | null = null;

    beforeEach(() => {
        vi.stubGlobal(
            "MutationObserver",
            class {
                constructor(callback: typeof observe) {
                    observe = callback;
                }
                observe() {}
            },
        );
    });
    afterEach(() => {
        Reflect.deleteProperty(document, "documentElement");
        Reflect.deleteProperty(document, "getElementById");
    });

    const element = (attrs: Attrs, id = "quiz-metadata-element") => ({
        id,
        getAttribute: (name: string) =>
            attrs[name.replace("data-meta-", "")] ?? null,
    });
    /** The quiz state Bunpro mirrors on the element. */
    const state = (attrs: Attrs) =>
        element({
            loc: "learn",
            info: JSON.stringify({ id: 994, type: "grammar_point" }),
            "session-id": "s1",
            ...attrs,
        });

    async function watch() {
        Object.assign(document, {
            documentElement: {},
            getElementById: () => current,
        });
        const m = await import("@/bunpro/lessonMisses");
        m.watchLessonMisses();
        return m;
    }
    const change = (el: ReturnType<typeof element>) =>
        observe([{ type: "attributes", target: el }]);

    it("counts a wrong attempt once the quiz moves on", async () => {
        const m = await watch();
        change(state({ "total-submissions-count": "3" }));
        change(
            state({
                "is-post-attempt": "true",
                "is-correct": "false",
                "total-submissions-count": "3",
            }),
        );
        change(state({ "total-submissions-count": "4" }));
        expect(m.takeLessonMisses("GrammarPoint", 994)).toBe(1);
        expect(m.takeLessonMisses("GrammarPoint", 994)).toBe(0);
    });

    it("doesn't count an undone or correct attempt", async () => {
        const m = await watch();
        change(state({ "total-submissions-count": "3" }));
        change(
            state({
                "is-post-attempt": "true",
                "is-correct": "false",
                "total-submissions-count": "3",
            }),
        );
        // Undone, then answered correctly.
        change(
            state({
                "is-post-attempt": "true",
                "is-correct": "true",
                "total-submissions-count": "3",
            }),
        );
        change(state({ "total-submissions-count": "4" }));
        expect(m.takeLessonMisses("GrammarPoint", 994)).toBe(0);
    });

    it("doesn't count across quiz sessions", async () => {
        const m = await watch();
        change(
            state({
                "is-post-attempt": "true",
                "is-correct": "false",
                "total-submissions-count": "3",
            }),
        );
        change(state({ "session-id": "s2", "total-submissions-count": "4" }));
        expect(m.takeLessonMisses("GrammarPoint", 994)).toBe(0);
    });

    it("reads the element when Bunpro adds it, and only that element", async () => {
        const m = await watch();
        current = state({
            "is-post-attempt": "true",
            "is-correct": "false",
            "total-submissions-count": "3",
        });
        observe([{ type: "childList" }]);
        change(element({ "total-submissions-count": "9" }, "other"));
        current = state({ "total-submissions-count": "4" });
        observe([{ type: "childList" }]);
        expect(m.takeLessonMisses("GrammarPoint", 994)).toBe(1);
    });

    it("ignores reviews, unknown items and unreadable state", async () => {
        const m = await watch();
        const wrong = { "is-post-attempt": "true", "is-correct": "false" };
        for (const attrs of [
            { loc: "review" },
            { info: "{not json" },
            { info: JSON.stringify({ id: 994, type: "kanji" }) },
            { info: JSON.stringify({ type: "grammar_point" }) },
        ]) {
            change(
                state({ ...wrong, ...attrs, "total-submissions-count": "3" }),
            );
            change(state({ ...attrs, "total-submissions-count": "4" }));
        }
        // No item or session at all.
        const bare = { loc: "learn", ...wrong };
        change(element({ ...bare, "total-submissions-count": "3" }));
        change(element({ loc: "learn", "total-submissions-count": "4" }));
        change(state({ ...wrong }));
        change(state({ "total-submissions-count": "x" }));
        expect(m.takeLessonMisses("GrammarPoint", 994)).toBe(0);
    });

    it("starts once the page is there", async () => {
        const m = await import("@/bunpro/lessonMisses");
        m.watchLessonMisses(); // no <html> yet
        Object.assign(document, {
            documentElement: {},
            getElementById: () => null,
        });
        document.dispatchEvent(new Event("DOMContentLoaded"));
        change(
            state({
                "is-post-attempt": "true",
                "is-correct": "false",
                "total-submissions-count": "3",
            }),
        );
        change(state({ "total-submissions-count": "4" }));
        expect(m.takeLessonMisses("GrammarPoint", 994)).toBe(1);
    });
});

describe("holding the reads of the due counts", () => {
    const timers = () =>
        vi.useFakeTimers({
            toFake: ["Date", "setTimeout", "clearTimeout"],
            now: NOW,
        });
    const due = `${API}/user/due`;
    const queue = `${API}/user/queue`;
    const slow = () => new Promise<void>(() => undefined);
    const withDueRead = (dueRead: (() => Promise<void>) | null) =>
        page(undefined, undefined, undefined, undefined, dueRead);

    it.each([due, queue, `${due}?x=1`, `${queue}?x=1`])(
        "sends %s only once the script has settled, and at once then",
        async (target) => {
            timers();
            const order: string[] = [];
            let release = () => {};
            const { win } = await page(
                () => {
                    order.push("request");
                    return new Response("{}");
                },
                undefined,
                undefined,
                undefined,
                () => {
                    order.push("wait");
                    return new Promise<void>((resolve) => (release = resolve));
                },
            );
            const read = win.fetch(target);
            await vi.advanceTimersByTimeAsync(2000);
            expect(order).toEqual(["wait"]);
            release();
            await read;
            expect(order).toEqual(["wait", "request"]);
            expect(vi.getTimerCount()).toBe(0);
        },
    );

    it("sends the request after 3 s when the script takes longer", async () => {
        timers();
        const { win } = await withDueRead(slow);
        let sent = false as boolean;
        void win.fetch(due).then(() => (sent = true));
        await vi.advanceTimersByTimeAsync(2999);
        expect(sent).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(sent).toBe(true);
    });

    it("sends the request after 3 s when nothing listens", async () => {
        timers();
        const { win } = await withDueRead(null);
        let sent = false as boolean;
        void win.fetch(due).then(() => (sent = true));
        await vi.advanceTimersByTimeAsync(2999);
        expect(sent).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(sent).toBe(true);
    });

    it("lets the request go at once when the script fails, and says so in the console", async () => {
        timers();
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const { win } = await withDueRead(() =>
            Promise.reject(new Error("broken")),
        );
        await win.fetch(due);
        expect(warn).toHaveBeenCalledWith(
            "[bunpro-fsrs] couldn't wait for the sync before a due count read",
            expect.any(Error),
        );
    });

    it("doesn't hold other verbs or other paths", async () => {
        timers();
        const { win } = await withDueRead(slow);
        await win.fetch(due, { method: "POST" });
        await win.fetch(queue, { method: "PATCH" });
        await win.fetch(`${API}/user_stats/review_queue`);
        await win.fetch(`${API}/user/advanced_settings`);
    });

    it("doesn't hold a read that follows the script's own nudge", async () => {
        timers();
        let starts = 0;
        const { win, answers } = await withDueRead(() => {
            starts++;
            return slow();
        });
        answers.refreshDueCounts();
        await win.fetch(due);
        await win.fetch(queue);
        expect(starts).toBe(0);
    });

    it("holds a read once the nudge's window has passed", async () => {
        timers();
        const { win, answers } = await withDueRead(slow);
        answers.refreshDueCounts();
        vi.setSystemTime(NOW + 2001);
        let sent = false as boolean;
        void win.fetch(due).then(() => (sent = true));
        await vi.advanceTimersByTimeAsync(100);
        expect(sent).toBe(false);
    });
});
