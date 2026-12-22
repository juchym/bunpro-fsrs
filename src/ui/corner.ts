/**
 * The script's corner of the page: one host holding a column of the notices
 * and, below them, the status indicator, so the notices sit above it.
 */
import { mountShadow } from "./page";

interface Corner {
    host: HTMLElement;
    notices: HTMLElement;
    /** Where the indicator is rendered. */
    slot: HTMLElement;
}

let current: Corner | null = null;

/** The corner, made again if Bunpro replaced the page and took it along. */
export function corner(): Corner {
    if (current?.host.isConnected) return current;
    const column = document.createElement("div");
    column.className = "corner";
    const notices = document.createElement("div");
    notices.className = "notices";
    const slot = document.createElement("div");
    column.append(notices, slot);
    const host = mountShadow("bunpro-fsrs-status", column);
    current = { host, notices, slot };
    return current;
}
