/** Settings → Log: every message the script told, newest first. */
import { CircleAlert, CircleCheck, CircleX } from "lucide-preact";
import { useEffect, useState } from "preact/hooks";

import { recover } from "@/bridge/recover";
import {
    type LogEntry,
    markNotificationsRead,
    notificationLog,
    onNotificationsChanged,
} from "@/storage";

/** Each kind's name and icon, as the status indicator's. */
const KINDS = {
    ok: ["OK", CircleCheck],
    warn: ["Warning", CircleAlert],
    error: ["Error", CircleX],
} as const;

/** The date and time, two digits each, so that all are equally long. */
function when(at: number): string {
    return new Date(at).toLocaleString(undefined, {
        day: "2-digit",
        month: "2-digit",
        year: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
    });
}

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
    const [entries, setEntries] = useState(notificationLog.load);
    useEffect(() => {
        const refresh = () => {
            // Left open in a background tab, it isn't seen.
            if (document.visibilityState === "visible") markNotificationsRead();
            setEntries(notificationLog.load());
        };
        const stop = onNotificationsChanged(refresh);
        document.addEventListener("visibilitychange", refresh);
        refresh();
        return () => {
            stop();
            document.removeEventListener("visibilitychange", refresh);
        };
    }, []);

    if (entries.length === 0) return <p>Nothing logged yet.</p>;
    return (
        <>
            <ul class="notifications">
                {[...entries].reverse().map((entry) => (
                    <Entry key={entry.id} entry={entry} />
                ))}
            </ul>
            <button onClick={() => notificationLog.save([])}>Clear</button>
        </>
    );
}
