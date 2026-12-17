/**
 * The few browser globals the tested code touches outside the DOM: the cookie
 * Bunpro's token comes from, events, and the path. Under happy-dom the DOM is
 * real and only the cookie is set. Notices go to the world.
 */
import { vi } from "vitest";

import { world } from "./world";

vi.mock("@/ui/notice", () => ({
    notify: (kind: string, text: string, options?: { repeat?: boolean }) => {
        world().notices.push({ kind, text });
        if (options?.repeat) world().repeated.push(text);
    },
}));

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
}
document.addEventListener("bunpro-fsrs:refresh-due", () => world().refreshes++);
