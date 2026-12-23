/**
 * The status indicator: one icon for what the script is doing. It can be
 * dragged anywhere; a click slides out the actions beside it: Settings, and on
 * item and deck pages the bridge button and its panels.
 */
import {
    CircleAlert,
    CircleCheck,
    CircleX,
    LoaderCircle,
    Settings,
    Unplug,
} from "lucide-preact";
import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";

import { getStatus, onStatusChange, type Status } from "@/status";
import { loadLink, onLinkChanged } from "@/storage";
import { plural } from "@/util";

import { openSettings } from "./dialog";
import { besideStyle, useDraggable } from "./draggable";
import { type Mark, RowButton, type RowProps, useUnread } from "./kit";

const isLinked = () => loadLink() !== null;

type Unread = ReturnType<typeof useUnread>;

type State = "syncing" | "disconnected" | "error" | "warning" | "synced";

/** The state, the first that applies: what is happening now outranks what was told. */
function stateOf(status: Status, linked: boolean, unread: Unread): State {
    if (status.syncing) return "syncing";
    if (status.ankiUnreachable || !linked) return "disconnected";
    if (unread.errors > 0) return "error";
    if (unread.warnings > 0) return "warning";
    return "synced";
}

function labelOf(
    state: State,
    status: Status,
    linked: boolean,
    unread: Unread,
): string {
    switch (state) {
        case "syncing":
            return "Syncing with Anki";
        case "disconnected":
            return linked
                ? "Can't reach AnkiConnect. Is Anki running?"
                : "Not linked to Anki: open Settings";
        case "error":
        case "warning":
            return `${[
                unread.errors > 0 && plural(unread.errors, "unread error"),
                unread.warnings > 0 &&
                    plural(unread.warnings, "unread warning"),
            ]
                .filter(Boolean)
                .join(", ")}: open Settings`;
        case "synced":
            return status.syncedAt === null
                ? "Linked to Anki"
                : `Synced with Anki at ${new Date(status.syncedAt).toLocaleTimeString(undefined, { timeStyle: "short" })}`;
    }
}

const ICONS = {
    syncing: LoaderCircle,
    disconnected: Unplug,
    error: CircleX,
    warning: CircleAlert,
    synced: CircleCheck,
};

/** The status, read again whenever it or the link changes. */
function useStatus(): { status: Status; linked: boolean } {
    const [status, setStatus] = useState(getStatus);
    const [linked, setLinked] = useState(isLinked);
    useEffect(() => {
        const refresh = () => {
            setStatus(getStatus());
            setLinked(isLinked());
        };
        const stops = [onStatusChange(refresh), onLinkChanged(refresh)];
        return () => stops.forEach((stop) => stop());
    }, []);
    return { status, linked };
}

/** The page the indicator is on. */
export interface Page {
    /** Another key is another page. */
    key: string;
    /** The bridge button of an item or deck page, and its panel. */
    bridge?: (row: RowProps) => ComponentChildren;
}

/**
 * Whether the actions are out. A click outside, Escape and another page put
 * them away; a click outside leaves an open panel.
 */
function useSlideOut(pageKey: string) {
    const [open, setOpen] = useState(false);
    const rootRef = useRef<HTMLDivElement>(null);
    const indicatorRef = useRef<HTMLButtonElement>(null);
    useLayoutEffect(() => setOpen(false), [pageKey]);
    useLayoutEffect(() => {
        if (!open) return;
        const outside = (event: Event) => {
            const root = rootRef.current;
            if (!root || event.composedPath().includes(root)) return;
            if (!root.querySelector(".panel")) setOpen(false);
        };
        const escape = (event: KeyboardEvent) => {
            if (event.key !== "Escape") return;
            setOpen(false);
            indicatorRef.current?.focus();
        };
        // Captured: Bunpro may stop its own events from reaching the document.
        document.addEventListener("click", outside, true);
        document.addEventListener("keydown", escape, true);
        return () => {
            document.removeEventListener("click", outside, true);
            document.removeEventListener("keydown", escape, true);
        };
    }, [open]);
    return { open, setOpen, rootRef, indicatorRef };
}

export function Indicator({ page }: { page: Page }) {
    const { status, linked } = useStatus();
    const unread = useUnread();
    const state = stateOf(status, linked, unread);
    const label = labelOf(state, status, linked, unread);
    const Icon = ICONS[state];
    const count = unread.errors + unread.warnings;
    const [mark, setMark] = useState<Mark | null>(null);
    const { open, setOpen, rootRef, indicatorRef } = useSlideOut(page.key);
    const { at, size, props } = useDraggable(
        () => setOpen((was) => !was),
        () => setOpen(false),
    );
    const corner = at?.corner ?? "bottom-left";
    return (
        <div ref={rootRef}>
            <button
                ref={indicatorRef}
                class={`indicator ${state}`}
                aria-label={label}
                aria-expanded={open}
                title={label}
                {...props}
            >
                <span class="chip">
                    <Icon size={24} />
                </span>
                {mark && <span class={`badge ${mark}`} />}
            </button>
            {/* Always there, so the bridge button knows its state before it shows. */}
            <div
                class={`actions ${corner.replace("-", " ")}${open ? " open" : ""}`}
                style={at ? besideStyle(at, size) : undefined}
            >
                <RowButton
                    icon={Settings}
                    label="Settings"
                    onClick={() => {
                        setOpen(false);
                        // This button is hidden by then, so the focus would be lost.
                        openSettings(
                            count > 0 ? "notifications" : "general",
                            () => indicatorRef.current?.focus(),
                        );
                    }}
                >
                    {count > 0 && <span class="count">{count}</span>}
                </RowButton>
                {page.bridge?.({ rowOpen: open, onMark: setMark })}
            </div>
        </div>
    );
}
