/** Opens a modal in a shadow root, so Bunpro's styles don't leak in (or ours out). */
import { render } from "preact";

import { mountShadow } from "./page";
import { Settings, type SettingsTab } from "./Settings";

let open = false;

/** Whether `event` is on the backdrop: events there have the dialog as target. */
function onBackdrop(dialog: HTMLDialogElement, event: MouseEvent): boolean {
    if (event.target !== dialog) return false;
    // So do those on its padding, which is inside its box.
    const { left, right, top, bottom } = dialog.getBoundingClientRect();
    const { clientX: x, clientY: y } = event;
    return x < left || x > right || y < top || y > bottom;
}

/**
 * Closes the dialog on a press and release both outside it: text selected
 * inside and released outside doesn't.
 */
function closeOnOutsideClick(dialog: HTMLDialogElement): void {
    let pressedOutside = false;
    dialog.addEventListener("pointerdown", (event) => {
        pressedOutside = onBackdrop(dialog, event);
    });
    dialog.addEventListener("click", (event) => {
        if (pressedOutside && onBackdrop(dialog, event)) dialog.close();
    });
}

export function openSettings(tab: SettingsTab = "general"): void {
    if (open) return;
    open = true;

    const dialog = document.createElement("dialog");
    const host = mountShadow("bunpro-fsrs-settings", dialog);

    const close = () => {
        render(null, dialog);
        host.remove();
        open = false;
    };
    dialog.addEventListener("close", close);
    closeOnOutsideClick(dialog);
    render(<Settings tab={tab} onClose={() => dialog.close()} />, dialog);
    dialog.showModal();
}
