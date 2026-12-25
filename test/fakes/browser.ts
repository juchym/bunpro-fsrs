/**
 * The few browser globals the tested code touches outside the DOM: the cookie
 * Bunpro's token comes from, events, and the path. Under happy-dom the DOM is
 * real and only the cookie is set. Notices go to the world.
 */
import { vi } from "vitest";

import type { LogExtra } from "@/storage";

import { world } from "./world";

vi.mock("@/ui/notice", () => ({
    notify: (kind: string, text: string, { recover, stats }: LogExtra = {}) => {
        world().notices.push({
            kind,
            text,
            ...(recover ? { recover } : {}),
            ...(stats?.length ? { stats } : {}),
        });
    },
}));

/** What `node` holds; `waitFor` without a container passes the document. */
function markup(node: Element | Document): string {
    // Not `instanceof Document`: happy-dom's `document` fails it.
    const element = "documentElement" in node ? node.documentElement : node;
    return element.innerHTML.slice(0, 5000);
}

if (typeof HTMLElement === "undefined") {
    // Node: just enough of a page.
    const doc = new EventTarget() as EventTarget & Record<string, unknown>;
    Object.assign(doc, {
        cookie: "frontend_api_token=test",
        visibilityState: "visible",
        body: null,
    });
    Object.assign(globalThis, {
        window: new EventTarget(),
        document: doc,
        location: { pathname: "/dashboard" },
    });
} else {
    // happy-dom (UI tests, `// @vitest-environment happy-dom`): a real DOM.
    document.cookie = "frontend_api_token=test";
    // Imported here: tests under node don't load testing-library.
    const { configure } = await import("@testing-library/preact");
    configure({
        // A busy machine needs more than the 1 s `findBy*` waits by default.
        asyncUtilTimeout: 5000,
        // The default prints with prettyDOM, which throws on our shadow roots
        // and so hides the real failure.
        getElementError(message, container) {
            const error = new Error(`${message}\n\n${markup(container)}`);
            error.name = "TestingLibraryElementError";
            return error;
        },
    });
}
document.addEventListener("bunpro-fsrs:refresh-due", () => world().refreshes++);
