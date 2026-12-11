/**
 * Shows the bridge button on grammar point, vocab and deck pages. Bunpro routes client-side, so the
 * URL is watched rather than page loads.
 */
import { render } from "preact";

import { parseItemPath } from "@/bunpro/items";

import { Bridge } from "./Bridge";
import { DeckBridge } from "./DeckBridge";
import { DIALOG_CSS } from "./styles";

const BRIDGE_CSS = `
.bridge {
    position: fixed;
    left: 16px;
    bottom: 16px;
    z-index: 2147483000;
    color-scheme: light dark;
    font: 14px/1.45 system-ui, sans-serif;
    color: CanvasText;
    max-width: min(420px, calc(100vw - 32px));
}
.panel {
    background: Canvas;
    border: 1px solid color-mix(in srgb, CanvasText 20%, transparent);
    border-radius: 10px;
    padding: 12px 16px;
    box-shadow: 0 6px 24px rgb(0 0 0 / 0.25);
}
h3 { margin: 0 0 8px; font-size: 16px; }
table { border-collapse: collapse; }
th { text-align: left; vertical-align: top; padding: 2px 12px 2px 0; white-space: nowrap; }
td { padding: 2px 0; }
`;

let host: HTMLElement | null = null;
let container: HTMLElement | null = null;
let shownKey: string | null = null;

/** `/decks/{code}/{slug}`; `/decks/my_decks` and `/decks/explore` have no slug. */
const DECK_PATH = /^\/decks\/([^/?#]+)\/[^/?#]+/;

function update() {
    const item = parseItemPath(location.pathname);
    const deck = item ? null : DECK_PATH.exec(location.pathname)?.[1];
    const key = item
        ? `${item.type}:${item.slug}`
        : deck
          ? `deck:${deck}`
          : null;
    if (key === shownKey) return;
    shownKey = key;
    if (key === null) {
        if (container) render(null, container);
        host?.remove();
        host = container = null;
        return;
    }
    if (!host) {
        host = document.createElement("div");
        host.id = "bunpro-fsrs-bridge";
        const root = host.attachShadow({ mode: "open" });
        const style = document.createElement("style");
        style.textContent = DIALOG_CSS + BRIDGE_CSS;
        container = document.createElement("div");
        container.className = "bridge";
        root.append(style, container);
        document.body.append(host);
    }
    render(
        item ? (
            <Bridge key={key} type={item.type} slug={item.slug} />
        ) : (
            <DeckBridge key={key} code={deck!} />
        ),
        container!,
    );
}

export function watchItemPages(): void {
    const start = () => {
        update();
        setInterval(update, 500);
    };
    if (document.body) start();
    else document.addEventListener("DOMContentLoaded", start, { once: true });
}
