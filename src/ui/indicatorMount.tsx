/**
 * Puts the status indicator on every Bunpro page, with the bridge button of
 * item and deck pages behind it. Bunpro's page is only read, never changed:
 * it all lives in the script's own host. Bunpro routes client-side, so the URL
 * is watched rather than page loads.
 */
import { render } from "preact";

import { parseItemPath } from "@/bunpro/items";
import { pageBody } from "@/util";

import { Bridge } from "./Bridge";
import { DeckBridge } from "./DeckBridge";
import { Indicator, type Page } from "./Indicator";
import { mountShadow, onPathChange } from "./page";

/** `/decks/{code}/{slug}`; `/decks/my_decks` and `/decks/explore` have no slug. */
const DECK_PATH = /^\/decks\/([^/?#]+)\/[^/?#]+/;

function pageAt(path: string): Page {
    const item = parseItemPath(path);
    // The keys remount the bridge button and its panel on another item or deck.
    if (item) {
        const key = `${item.type}:${item.slug}`;
        return {
            key,
            bridge: (row) => (
                <Bridge key={key} type={item.type} slug={item.slug} {...row} />
            ),
        };
    }
    const deck = DECK_PATH.exec(path)?.[1];
    if (!deck) return { key: path };
    const key = `deck:${deck}`;
    return {
        key,
        bridge: (row) => <DeckBridge key={key} code={deck} {...row} />,
    };
}

/** Mounts the indicator once. */
export function mountIndicator(): void {
    /** Where the indicator was last rendered. */
    let slot: HTMLElement | null = null;

    function draw(into: HTMLElement): void {
        render(<Indicator page={pageAt(location.pathname)} />, into);
    }

    // Renders the indicator if it isn't there (Bunpro may have dropped the host).
    function place(): HTMLElement {
        if (slot?.isConnected) return slot;
        // Unmounted, so the old one stops listening.
        if (slot) render(null, slot);
        slot = document.createElement("div");
        mountShadow("bunpro-fsrs-status", slot);
        draw(slot);
        return slot;
    }

    // At most one check a frame, however many changes the page makes.
    let frame = 0;
    const placeSoon = () => {
        if (frame) return;
        frame = requestAnimationFrame(() => {
            frame = 0;
            place();
        });
    };

    const start = () => {
        place();
        onPathChange(() => draw(place()));
        // Bunpro's React may replace the page, and our host with it.
        new MutationObserver(placeSoon).observe(document.body, {
            childList: true,
        });
    };
    if (pageBody()) start();
    else document.addEventListener("DOMContentLoaded", start, { once: true });
}
