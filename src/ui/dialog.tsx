/** Opens a modal in a shadow root, so Bunpro's styles don't leak in (or ours out). */
import { render } from "preact";

import { Settings } from "./Settings";
import { DIALOG_CSS } from "./styles";

let open = false;

export function openSettings(): void {
    if (open) return;
    open = true;

    const host = document.createElement("div");
    host.id = "bunpro-fsrs-settings";
    const root = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = DIALOG_CSS;
    const dialog = document.createElement("dialog");
    root.append(style, dialog);
    document.body.append(host);

    const close = () => {
        render(null, dialog);
        host.remove();
        open = false;
    };
    dialog.addEventListener("close", close);
    render(<Settings onClose={() => dialog.close()} />, dialog);
    dialog.showModal();
}
