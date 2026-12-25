/**
 * A simulated Bunpro page: a tiny app that sends with the page's `fetch` what
 * Bunpro's app sends, and the server side that answers it from the fake's
 * world (test/fakes/world.ts). It isn't Bunpro's page.
 */
import { bunpro, countedByBunpro, missedOnBunpro, world } from "../fakes/world";

interface SimApp {
    /** When the page's first script ran (performance.now()). */
    firstScriptAt: number;
    /** Whether `fetch` was already wrapped then. */
    hookedAtStart: boolean;
    /** Opens a review session, as the review page does. */
    startSession: () => Promise<string>;
    /** Sends an item's final answer. */
    answer: (reviewId: number, correct: boolean) => Promise<string>;
    lessonQuiz: () => Promise<string>;
    setStage: (reviewId: number, stage: number) => Promise<string>;
    /** Changes route, as Bunpro's client-side router does. */
    visit: (path: string) => void;
}

declare global {
    interface Window {
        sim: SimApp;
    }
}

/** Runs in the page: it may use nothing from outside itself. */
function app(): void {
    const firstScriptAt = performance.now();
    const hookedAtStart = !window.fetch.toString().includes("[native code]");
    document.cookie = "frontend_api_token=test; path=/";
    const api = async (path: string, method = "GET", body?: unknown) => {
        const response = await fetch(
            `https://api.bunpro.jp/api/frontend${path}`,
            {
                method,
                headers: {
                    Authorization: "Token token=test",
                    "Content-Type": "application/json",
                },
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            },
        );
        return response.text();
    };
    const readDue = () => {
        void api("/user/due");
        void api("/user/queue");
    };
    window.sim = {
        firstScriptAt,
        hookedAtStart,
        startSession: () => api("/reviews/quiz_index"),
        answer: (reviewId, correct) =>
            api(`/reviews/${reviewId}/update`, "POST", { correct }),
        lessonQuiz: () => api("/learn/quiz", "POST"),
        setStage: (reviewId, stage) =>
            api("/reviews/update_via_action_type", "PATCH", {
                action_type: "set_streak",
                review_ids: [reviewId],
                new_streak: stage,
            }),
        visit: (path) => history.pushState(null, "", path),
    };
    window.addEventListener("focus", readDue);
    readDue();
}

/** The page for any path of bunpro.jp. */
export const html = (): string => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<link rel="icon" href="data:,">
<title>Bunpro (simulated)</title>
<script>(${app.toString()})();</script>
</head>
<body><main>Simulated Bunpro</main></body>
</html>`;

/** A review of the world as Bunpro's quiz lists carry it. */
function entry(gp: number) {
    const [, reply] = bunpro("POST", "/reviews/hydrate_reviewables", {
        reviewables: [["GrammarPoint", gp]],
    });
    const { data } = reply as { data: unknown[] };
    return {
        data: data[0],
        included: [
            {
                type: "grammar_point",
                attributes: { title: `gp${gp}`, slug: `gp${gp}` },
            },
        ],
    };
}

/** The reviews due on Bunpro now. */
function session() {
    const due = [...world().reviews].flatMap(([gp, r]) =>
        r.next !== null && r.next <= Date.now() ? [entry(gp)] : [],
    );
    return {
        review_session_id: 1,
        pending_wrapup: [],
        pending_attempt: due,
        total_pending_wrapup_count: 0,
        total_pending_attempt_count: due.length,
    };
}

/**
 * The reply to the page's API request. The script reads nothing of the replies
 * to the due counts and an answer, so those only say what they answer.
 */
export function pageApi(
    method: string,
    path: string,
    body: unknown,
): [number, unknown] {
    if (method === "GET" && (path === "/user/due" || path === "/user/queue"))
        return [200, {}];
    if (method === "GET" && path === "/reviews/quiz_index")
        return [200, session()];
    if (method === "POST" && path === "/learn/quiz")
        return [
            200,
            { pending_attempt: [...world().reviews.keys()].map(entry) },
        ];
    const answered = /^\/reviews\/(\d+)\/update$/.exec(path);
    if (method === "POST" && answered) {
        const id = Number(answered[1]);
        const { correct } = body as { correct: boolean };
        if (correct) countedByBunpro(id);
        else missedOnBunpro(id);
        return [200, { sim: `answer ${id}` }];
    }
    const [status, reply] = bunpro(method, path, body);
    return [status, reply];
}
