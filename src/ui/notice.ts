/** Small notices in the bottom-left corner, above the bridge button. */
let box: HTMLElement | null = null;

const CSS = `
:host { all: initial; }
.notices {
    position: fixed;
    left: 16px;
    bottom: 64px;
    z-index: 2147483000;
    display: flex;
    flex-direction: column;
    gap: 6px;
    max-width: min(420px, calc(100vw - 32px));
    font: 14px/1.4 system-ui, sans-serif;
    color-scheme: light dark;
}
.notice {
    padding: 8px 12px;
    border-radius: 8px;
    background: Canvas;
    color: CanvasText;
    border-left: 4px solid #2f9e44;
    box-shadow: 0 4px 16px rgb(0 0 0 / 0.25);
}
.notice.warn { border-left-color: #e9a400; }
`;

function container(): HTMLElement {
    if (box?.isConnected) return box;
    const host = document.createElement("div");
    host.id = "bunpro-fsrs-notices";
    const root = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = CSS;
    box = document.createElement("div");
    box.className = "notices";
    root.append(style, box);
    document.body.append(host);
    return box;
}

export function notify(kind: "ok" | "warn", text: string): void {
    console.info(`[bunpro-fsrs] ${text}`);
    if (!document.body) return;
    const el = document.createElement("div");
    el.className = `notice ${kind}`;
    el.textContent = text;
    container().append(el);
    setTimeout(() => el.remove(), kind === "ok" ? 4000 : 10000);
}
