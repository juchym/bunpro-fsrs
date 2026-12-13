/**
 * Shows the bridge button on grammar point, vocab and deck pages. Bunpro routes client-side, so the
 * URL is watched rather than page loads.
 */
import { render } from "preact";

import { parseItemPath } from "@/bunpro/items";
import { pageBody } from "@/util";

import { Bridge } from "./Bridge";
import { DeckBridge } from "./DeckBridge";
import { mountShadow, onPathChange } from "./page";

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
        container = document.createElement("div");
        container.className = "bridge";
        host = mountShadow("bunpro-fsrs-bridge", container);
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
        onPathChange(update);
    };
    if (pageBody()) start();
    else document.addEventListener("DOMContentLoaded", start, { once: true });
}
