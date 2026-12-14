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
    const deck = item ? undefined : DECK_PATH.exec(location.pathname)?.[1];
    // The key remounts the panel on another page.
    const shown = item
        ? {
              key: `${item.type}:${item.slug}`,
              view: (key: string) => (
                  <Bridge key={key} type={item.type} slug={item.slug} />
              ),
          }
        : deck
          ? {
                key: `deck:${deck}`,
                view: (key: string) => <DeckBridge key={key} code={deck} />,
            }
          : null;
    if (shown === null) {
        shownKey = null;
        if (!container) return; // most pages: nothing shown
        render(null, container);
        host?.remove();
        host = container = null;
        return;
    }
    if (shown.key === shownKey) return;
    shownKey = shown.key;
    if (!container) {
        container = document.createElement("div");
        container.className = "bridge";
        host = mountShadow("bunpro-fsrs-bridge", container);
    }
    render(shown.view(shown.key), container);
}

export function watchItemPages(): void {
    const start = () => {
        update();
        onPathChange(update);
    };
    if (pageBody()) start();
    else document.addEventListener("DOMContentLoaded", start, { once: true });
}
