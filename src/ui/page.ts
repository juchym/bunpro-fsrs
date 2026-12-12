/** Helpers for living inside Bunpro's page. */

/**
 * Appends a host element with a shadow root holding `css` and `child`, so
 * Bunpro's styles don't leak in (or ours out). Returns the host.
 */
export function mountShadow(id: string, css: string, child: HTMLElement) {
    const host = document.createElement("div");
    host.id = id;
    const style = document.createElement("style");
    style.textContent = css;
    host.attachShadow({ mode: "open" }).append(style, child);
    document.body.append(host);
    return host;
}

const listeners: (() => void)[] = [];
let path: string | null = null;

/**
 * Calls `listener` whenever the URL path changes. Bunpro routes client-side,
 * so one shared check every 500 ms watches it rather than page loads.
 */
export function onPathChange(listener: () => void): void {
    listeners.push(listener);
    if (path !== null) return;
    path = location.pathname;
    setInterval(() => {
        if (location.pathname === path) return;
        path = location.pathname;
        for (const l of listeners) l();
    }, 500);
}
