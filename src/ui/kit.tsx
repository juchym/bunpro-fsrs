/** Small pieces the panels and Settings share. */
import type { ComponentChildren } from "preact";

/** A floating panel by the bridge button: a title, content, then buttons. */
export function Panel({
    title,
    children,
    buttons,
}: {
    title?: string;
    children?: ComponentChildren;
    buttons?: ComponentChildren;
}) {
    return (
        <div class="panel">
            {title && <h3>{title}</h3>}
            {children}
            {buttons !== undefined && <Buttons>{buttons}</Buttons>}
        </div>
    );
}

export const Buttons = ({ children }: { children: ComponentChildren }) => (
    <div class="buttons">{children}</div>
);

/** An error with Try again, and Cancel (or another way out) if given. */
export function Failed({
    message,
    onRetry,
    onCancel,
    cancel = "Cancel",
}: {
    message: string;
    onRetry: () => void;
    onCancel?: () => void;
    cancel?: string;
}) {
    return (
        <>
            <p class="error">{message}</p>
            <Buttons>
                {onCancel && <button onClick={onCancel}>{cancel}</button>}
                <button class="primary" onClick={onRetry}>
                    Try again
                </button>
            </Buttons>
        </>
    );
}

/** Before anything that writes to Anki's collection. */
export const CLOSE_ANKI = "Close Anki's Browser and editor first.";

export function Problems({ items }: { items: string[] }) {
    return items.length === 0 ? null : (
        <ul class="error">
            {items.map((p, i) => (
                <li key={i}>{p}</li>
            ))}
        </ul>
    );
}
