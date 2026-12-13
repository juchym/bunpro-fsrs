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

export function notify(kind: "ok" | "warn", text: string): void {
    console.info(`[bunpro-fsrs] ${text}`);
    if (!pageBody()) return;
    const el = document.createElement("div");
    el.className = `notice ${kind}`;
    el.textContent = text;
    container().append(el);
    setTimeout(() => el.remove(), kind === "ok" ? 4000 : 10000);
}
