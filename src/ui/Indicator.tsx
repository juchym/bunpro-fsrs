/** The status indicator: one icon for what the script is doing, a click syncs. */
import {
    CircleAlert,
    CircleCheck,
    CircleX,
    LoaderCircle,
    Unplug,
} from "lucide-preact";
import { useEffect, useState } from "preact/hooks";

import { getStatus, onStatusChange, type Status } from "@/status";
import { loadLink, onLinkChanged } from "@/storage";
import { plural } from "@/util";

const isLinked = () => loadLink() !== null;

type State = "syncing" | "disconnected" | "error" | "warning" | "synced";

/** The state, the first that applies: what is happening now outranks what was told. */
function stateOf(status: Status, linked: boolean): State {
    if (status.syncing) return "syncing";
    if (status.ankiUnreachable || !linked) return "disconnected";
    if (status.errors > 0) return "error";
    if (status.warnings > 0) return "warning";
    return "synced";
}

function labelOf(state: State, status: Status, linked: boolean): string {
    switch (state) {
        case "syncing":
            return "Syncing with Anki";
        case "disconnected":
            return linked
                ? "Can't reach AnkiConnect. Is Anki running?"
                : "Not linked to Anki: open Settings";
        case "error":
        case "warning":
            return [
                status.errors > 0 && plural(status.errors, "error"),
                status.warnings > 0 && plural(status.warnings, "warning"),
            ]
                .filter(Boolean)
                .join(", ");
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

export function Indicator({ onSync }: { onSync: () => void }) {
    const { status, linked } = useStatus();
    const state = stateOf(status, linked);
    const label = labelOf(state, status, linked);
    const Icon = ICONS[state];
    return (
        <button
            class={`indicator ${state}`}
            aria-label={label}
            title={label}
            onClick={onSync}
        >
            <span class="chip">
                <Icon size={24} />
            </span>
        </button>
    );
}
