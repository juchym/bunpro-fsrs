/**
 * The few browser globals the tested code touches outside the DOM: the cookie
 * Bunpro's token comes from, events, and the path. Notices go to the world.
 */
import { vi } from "vitest";

import { world } from "./world";

vi.mock("@/ui/notice", () => ({
    notify: (kind: string, text: string) =>
        world().notices.push({ kind, text }),
}));

const doc = new EventTarget() as EventTarget & Record<string, unknown>;
Object.assign(doc, {
    cookie: "frontend_api_token=test",
    visibilityState: "visible",
    body: null,
});
doc.addEventListener("bunpro-fsrs:refresh-due", () => world().refreshes++);

Object.assign(globalThis, {
    window: new EventTarget(),
    document: doc,
    location: { pathname: "/dashboard" },
});
