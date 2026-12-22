/** Helpers for living inside Bunpro's page. */
import CSS from "./styles.css?inline";

/**
 * Appends a host element with a shadow root holding our stylesheet and
 * `child`, so Bunpro's styles don't leak in (or ours out). Returns the host.
 */
export function mountShadow(id: string, child: HTMLElement) {
    const host = document.createElement("div");
    host.id = id;
    host.style.colorScheme = bunproIsDark() ? "dark" : "light";
    // Its own stacking context, above Bunpro's: our z-indexes never mix with
    // Bunpro's. Isolation alone would put it at Bunpro's z-index 0 layer.
    host.style.position = "relative";
    host.style.zIndex = "2147483000";
    host.style.isolation = "isolate";
    const style = document.createElement("style");
    style.textContent = CSS;
    host.attachShadow({ mode: "open" }).append(style, child);
    document.body.append(host);
    return host;
}

/**
 * Whether Bunpro's theme is dark, from its background colour; it sets native
 * controls (checkboxes, select menus, scrollbars) to match. Firefox has no
 * :host-context(), so the stylesheet can't tell by itself. Older Rails pages
 * have no `--c-*` variables: there it's their theme variable on <body>, or
 * failing that <body>'s background.
 */
function bunproIsDark(): boolean {
    const triple = getComputedStyle(document.documentElement)
        .getPropertyValue("--c-secondary-bg")
        .trim();
    if (triple) return isDark(`rgb(${triple})`);
    const body = getComputedStyle(document.body);
    return isDark(
        body.getPropertyValue("--bg_secondary") || body.backgroundColor,
    );
}

/** A transparent or unreadable colour counts as light, the default. */
function isDark(color: string): boolean {
    const [, channels = ""] = /^rgba?\((.*)\)$/.exec(color.trim()) ?? [];
    const [r = NaN, g = NaN, b = NaN, alpha = 1] = channels
        .trim()
        .split(/[\s,/]+/)
        .map(Number.parseFloat);
    return alpha !== 0 && r + g + b < 384;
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
