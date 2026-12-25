/** Settings → Log: every message the script told, newest first. */
import { useEffect, useState } from "preact/hooks";

import { recover } from "@/bridge/recover";
import {
    clearNotifications,
    loadNotifications,
    type LogEntry,
    markNotificationsRead,
} from "@/storage";
import { when } from "@/util";

import { CircleAlert, CircleCheck, CircleX } from "./icons";
import { followLog } from "./kit";

/** Each kind's name and icon, as the status indicator's. */
const KINDS = {
    ok: ["OK", CircleCheck],
    warn: ["Warning", CircleAlert],
    error: ["Error", CircleX],
} as const;

/** Sends the answers an entry says were ignored; what happens is logged. */
function Recover({ id }: { id: number }) {
    const [busy, setBusy] = useState(false);
    const run = () => {
        setBusy(true);
        void recover(id).finally(() => setBusy(false));
    };
    return (
        <button class="recover" disabled={busy} onClick={run}>
            Recover
        </button>
    );
}

function Entry({ entry }: { entry: LogEntry }) {
    const [name, Icon] = KINDS[entry.kind];
    return (
        <li>
            <time>{when(entry.at)}</time>
            <span class={`kind ${entry.kind}`} role="img" aria-label={name}>
                <Icon size={16} />
            </span>
            <span class="text">{entry.text}</span>
            {entry.recover && <Recover id={entry.id} />}
        </li>
    );
}

/** The log; what is shown on a visible page counts as read. */
export function Notifications() {
    // null until the first read is done.
    const [entries, setEntries] = useState<LogEntry[] | "unreadable" | null>(
        null,
    );
    useEffect(() => {
        const { refresh, stop } = followLog(loadNotifications, (found) => {
            const newest = found?.[0];
            // Left open in a background tab, it isn't seen.
            if (newest && document.visibilityState === "visible")
                markNotificationsRead(newest.id);
            setEntries(found ?? "unreadable");
        });
        document.addEventListener("visibilitychange", refresh);
        return () => {
            stop();
            document.removeEventListener("visibilitychange", refresh);
        };
    }, []);

    if (entries === null) return null;
    if (entries === "unreadable")
        return <p>Can't read the Log in this browser's storage.</p>;
    if (entries.length === 0) return <p>Nothing logged yet.</p>;
    return (
        <>
            <ul class="notifications">
                {entries.map((entry) => (
                    <Entry key={entry.id} entry={entry} />
                ))}
            </ul>
            <button onClick={() => void clearNotifications()}>Clear</button>
        </>
    );
}
