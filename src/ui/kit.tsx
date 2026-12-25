/** Small pieces the panels and Settings share. */
import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";

import { onNotificationsChanged, unreadCounts } from "@/storage";

import { type IconComponent, X } from "./icons";

/**
 * Gives `show` what `read` finds in the Log (null if it can't be read), now and
 * after every change. One read runs at a time, and one more after it if the Log
 * changed meanwhile, so a late reply never overwrites a newer one; none is shown
 * after `stop`.
 */
export function followLog<T>(
    read: () => Promise<T>,
    show: (found: T | null) => void,
) {
    let running = false;
    let again = false;
    let stopped = false;
    const refresh = async () => {
        again = true;
        if (running) return;
        running = true;
        while (again) {
            again = false;
            const found = await read().catch(() => null);
            if (!stopped) show(found);
        }
        running = false;
    };
    const changed = () => void refresh();
    const unsubscribe = onNotificationsChanged(changed);
    changed();
    return {
        refresh: changed,
        stop: () => {
            stopped = true;
            again = false;
            unsubscribe();
        },
    };
}

const NONE_UNREAD = { errors: 0, warnings: 0 };

/** The unread errors and warnings, kept current with every tab's. */
export function useUnread() {
    const [unread, setUnread] = useState(NONE_UNREAD);
    useEffect(
        () =>
            followLog(unreadCounts, (found) => setUnread(found ?? NONE_UNREAD))
                .stop,
        [],
    );
    return unread;
}

/** What the indicator's dot says of the page's item or deck. */
export type Mark = "bridged" | "error";

/** What the indicator's row and its bridge button tell each other. */
export interface RowProps {
    /** A panel is only open while the row is out. */
    rowOpen?: boolean;
    onMark?: (mark: Mark | null) => void;
}

/** Puts `mark` on the indicator, and takes it back when it goes or the page is left. */
export function useMark(mark: Mark | null, onMark: RowProps["onMark"]) {
    useEffect(() => {
        if (!mark) return;
        onMark?.(mark);
        return () => onMark?.(null);
    }, [mark, onMark]);
}

/** A button of the indicator's row: an icon, its words for hover and screen readers. */
export function RowButton({
    icon: Icon,
    label,
    title = label,
    children,
    ...props
}: {
    icon: IconComponent;
    label: string;
    title?: string | undefined;
    class?: string;
    disabled?: boolean;
    onClick?: () => void;
    children?: ComponentChildren;
}) {
    return (
        <button aria-label={label} title={title} {...props}>
            <Icon size={24} />
            {children}
        </button>
    );
}

/** The × in the top corner of Settings and the panels. */
export const CloseButton = ({ onClick }: { onClick: () => void }) => (
    <button class="close" aria-label="Close" title="Close" onClick={onClick}>
        <X size={20} />
    </button>
);

/** A bridge button's panel, beside the indicator: a title, content, then buttons. */
export function Panel({
    title,
    children,
    buttons,
    onClose,
}: {
    title?: string;
    children?: ComponentChildren;
    buttons?: ComponentChildren;
    onClose?: () => void;
}) {
    return (
        <div class="panel">
            {onClose && <CloseButton onClick={onClose} />}
            {title && <h3>{title}</h3>}
            {children}
            {buttons !== undefined && <Buttons>{buttons}</Buttons>}
        </div>
    );
}

export const Buttons = ({ children }: { children: ComponentChildren }) => (
    <div class="buttons">{children}</div>
);

/** An error with Try again, and Cancel if given. */
export function Failed({
    message,
    onRetry,
    onCancel,
}: {
    message: string;
    onRetry: () => void;
    onCancel?: (() => void) | undefined;
}) {
    return (
        <>
            <p class="error">{message}</p>
            <Buttons>
                {onCancel && <button onClick={onCancel}>Cancel</button>}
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
