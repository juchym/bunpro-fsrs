/** Small notices in the bottom-left corner, above the status indicator. */
import { setNoticeCounts } from "@/status";
import { pageBody } from "@/util";

import { corner } from "./corner";

function closeButton(label: string, onClick: () => void): HTMLButtonElement {
    const button = document.createElement("button");
    button.setAttribute("aria-label", label);
    button.title = label;
    button.addEventListener("click", onClick);
    return button;
}

/** Tells the indicator what is shown: it is derived from the notices, not kept. */
function publishCounts(box: HTMLElement): void {
    setNoticeCounts(
        box.querySelectorAll(".notice.error").length,
        box.querySelectorAll(".notice.warn").length,
    );
}

/** "Dismiss all" is offered at the top while two or more notices are shown. */
function syncDismissAll(box: HTMLElement): void {
    const all = box.querySelector(".dismiss-all");
    const many = box.querySelectorAll(".notice").length >= 2;
    if (many && !all) {
        const button = closeButton("Dismiss all", () => {
            box.replaceChildren();
            publishCounts(box);
        });
        button.className = "dismiss-all";
        button.textContent = "Dismiss all";
        box.prepend(button);
    } else if (!many) {
        all?.remove();
    }
}

/**
 * Every message goes to the console. Warnings and errors are also shown on the
 * page, and stay until closed, so none is missed; so is an "ok" one with
 * `show` (the results of a run the user asked for). Each call adds one, even
 * if it reads like one still shown: callers tell a problem that persists only
 * once.
 */
export function notify(
    kind: "ok" | "warn" | "error",
    text: string,
    { show = false } = {},
): void {
    console.info(`[bunpro-fsrs] ${text}`);
    if (kind === "ok" && !show) return;
    if (!pageBody()) return;
    const box = corner().notices;
    const el = document.createElement("div");
    el.className = `notice ${kind}`;
    const message = document.createElement("span");
    message.className = "text";
    message.textContent = text;
    const close = closeButton("Dismiss", () => {
        el.remove();
        syncDismissAll(box);
        publishCounts(box);
    });
    close.className = "close";
    close.textContent = "×";
    el.append(message, close);
    box.append(el);
    syncDismissAll(box);
    publishCounts(box);
}
