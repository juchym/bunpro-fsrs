/** Small notices in the bottom-left corner, above the bridge button. */
import { mountShadow } from "./page";
import { pageBody } from "@/util";

let box: HTMLElement | null = null;

function container(): HTMLElement {
    if (box?.isConnected) return box;
    box = document.createElement("div");
    box.className = "notices";
    mountShadow("bunpro-fsrs-notices", box);
    return box;
}

function closeButton(label: string, onClick: () => void): HTMLButtonElement {
    const button = document.createElement("button");
    button.setAttribute("aria-label", label);
    button.title = label;
    button.addEventListener("click", onClick);
    return button;
}

/** "Dismiss all" is offered at the top while two or more notices are shown. */
function syncDismissAll(box: HTMLElement): void {
    const all = box.querySelector(".dismiss-all");
    const many = box.querySelectorAll(".notice").length >= 2;
    if (many && !all) {
        const button = closeButton("Dismiss all", () => {
            box.replaceChildren();
        });
        button.className = "dismiss-all";
        button.textContent = "Dismiss all";
        box.prepend(button);
    } else if (!many) {
        all?.remove();
    }
}

/**
 * Notices stay until closed, so none is missed. A repeat of one shown isn't
 * added, so a report that comes round again (the sync) doesn't pile up; `repeat`
 * is for a separate event (an answer) that must be seen even if it reads the same.
 */
export function notify(
    kind: "ok" | "warn",
    text: string,
    options: { repeat?: boolean } = {},
): void {
    console.info(`[bunpro-fsrs] ${text}`);
    if (!pageBody()) return;
    const box = container();
    const shown = [...box.querySelectorAll(`.notice.${kind} .text`)];
    if (!options.repeat && shown.some((t) => t.textContent === text)) return;
    const el = document.createElement("div");
    el.className = `notice ${kind}`;
    const message = document.createElement("span");
    message.className = "text";
    message.textContent = text;
    const close = closeButton("Dismiss", () => {
        el.remove();
        syncDismissAll(box);
    });
    close.className = "close";
    close.textContent = "×";
    el.append(message, close);
    box.append(el);
    syncDismissAll(box);
}
