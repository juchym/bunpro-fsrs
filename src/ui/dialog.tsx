/** Opens a modal in a shadow root, so Bunpro's styles don't leak in (or ours out). */
import { render } from "preact";

import { mountShadow } from "./page";
import { Settings } from "./Settings";
import { DIALOG_CSS } from "./styles";

let open = false;

export function openSettings(): void {
    if (open) return;
    open = true;

    const dialog = document.createElement("dialog");
    const host = mountShadow("bunpro-fsrs-settings", DIALOG_CSS, dialog);

    const close = () => {
        render(null, dialog);
        host.remove();
        open = false;
    };
    dialog.addEventListener("close", close);
    render(<Settings onClose={() => dialog.close()} />, dialog);
    dialog.showModal();
}
