/**
 * Puts the status indicator in the corner of every Bunpro page. Bunpro's page
 * is only read, never changed: the indicator lives in the script's own host.
 */
import { render } from "preact";

import { pageBody } from "@/util";

import { corner } from "./corner";
import { Indicator } from "./Indicator";
import { onPathChange } from "./page";

/** Mounts the indicator once; `sync` runs when it is clicked. */
export function mountIndicator(sync: () => void): void {
    /** The slot the indicator was last rendered into. */
    let rendered: HTMLElement | null = null;

    // Renders the indicator if it isn't there (Bunpro may have dropped the host).
    function place(): void {
        const { slot } = corner();
        if (rendered === slot) return;
        render(<Indicator onSync={sync} />, slot);
        rendered = slot;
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
        onPathChange(place);
        // Bunpro's React may replace the page, and our host with it.
        new MutationObserver(placeSoon).observe(document.body, {
            childList: true,
        });
    };
    if (pageBody()) start();
    else document.addEventListener("DOMContentLoaded", start, { once: true });
}
