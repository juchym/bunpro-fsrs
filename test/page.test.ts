/**
 * What the script reads from Bunpro's page: answers and lesson quizzes through
 * the fetch hook it injects (run here in a sandbox with a fake page fetch), and
 * lesson-quiz misses from the quiz's metadata element.
 */
import { setMaxListeners } from "node:events";
import vm from "node:vm";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetWorld } from "./fakes/world";

const NOW = new Date(2026, 11, 13, 10, 0).getTime();
// Every page() adds its listeners to the one document.
setMaxListeners(0, document);
const API = "https://api.bunpro.jp/api/frontend";

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    resetWorld();
    vi.resetModules();
});
afterEach(() => {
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
    answers.watchAnswers((a) => heard.push(a));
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
        CustomEvent,
        Event,
        Request,
        URL,
        console,
    });
    vm.runInContext(code, context);
    return {
        win,
        heard,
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
        expect(heard).toEqual([
            { reviewId: 5, correct: true, at: NOW },
            { reviewId: 6, correct: false, at: NOW },
        ]);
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
                detail: JSON.stringify({ reviewId: 5, body: "{}" }),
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
        watchAnswers(() => undefined);
        Reflect.deleteProperty(document, "createElement");
        Reflect.deleteProperty(document, "head");
        expect(appended).toHaveLength(1);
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
    const state = (id: number, misses: number) => ({
        misses,
        review: {
            id,
            item: { type: "Vocab", id: 1030 },
            streak: 5,
            nextReview: "2026-12-16T07:47:47.138Z",
            timesStudied: 2,
            accuracy: 50,
            recurringMastered: false,
            updatedAt: Date.parse("2026-12-16T07:49:41.789Z"),
            startedAt: null,
        },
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
