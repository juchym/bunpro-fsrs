/** Settings → Log: every message the script told, newest first. */
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";

import { entryTitle } from "@/bridge/entries";
import { exportName, logExport } from "@/bridge/logExport";
import { recover } from "@/bridge/recover";
import { itemPageById } from "@/bunpro/items";
import {
    clearNotifications,
    loadAllNotifications,
    loadNotifications,
    type LogEntry,
    markNotificationsRead,
    scriptVersion,
} from "@/storage";
import { messageOf, when } from "@/util";

import { CircleAlert, CircleCheck, CircleX, Download, Trash } from "./icons";
import { followLog } from "./kit";

/** Each kind's name and icon, as the status indicator's. */
const KINDS = {
    ok: ["OK", CircleCheck],
    warn: ["Warning", CircleAlert],
    error: ["Error", CircleX],
} as const;

/** How many entries are shown at first, and how many "Show more" adds. */
const PAGE = 100;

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

/** An entry's text; if it is about one item, its title links to the item's page. */
function Text({ text, stats }: LogEntry) {
    const [first, ...others] = stats ?? [];
    const title = first && others.length === 0 ? entryTitle(text) : null;
    if (!first || title === null) return <span class="text">{text}</span>;
    return (
        <span class="text">
            {/* A new tab: the user may be in a review session. */}
            <a href={itemPageById(first.item)} target="_blank" rel="noreferrer">
                {title}
            </a>
            {text.slice(title.length)}
        </span>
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
            <Text {...entry} />
            {entry.recover && <Recover id={entry.id} />}
        </li>
    );
}

/**
 * Saves files to the user's downloads. A file's URL is kept until the next one
 * or `close`: revoked right after the click, the download could fail.
 */
function downloader() {
    let url = "";
    let closed = false;
    const revoke = () => {
        if (url) URL.revokeObjectURL(url);
        url = "";
    };
    return {
        revoke,
        save: (name: string, content: string) => {
            // No URL once closed: nothing would revoke it.
            if (closed) return;
            url = URL.createObjectURL(
                new Blob([content], { type: "application/json" }),
            );
            // Never in the page, so Bunpro's listeners don't see the click.
            const link = document.createElement("a");
            link.href = url;
            link.download = name;
            link.click();
        },
        close: () => {
            closed = true;
            revoke();
        },
    };
}

/** Export: every entry, whatever is searched for. */
function useExport() {
    const [downloads] = useState(downloader);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    // A layout effect: registered before the tab can close, not a frame later.
    useLayoutEffect(() => downloads.close, [downloads]);

    const run = async () => {
        setBusy(true);
        setError(null);
        downloads.revoke();
        try {
            const entries = await loadAllNotifications();
            const now = Date.now();
            const file = logExport(entries, scriptVersion(), now);
            downloads.save(exportName(now), JSON.stringify(file, null, 2));
        } catch (e) {
            setError(`Couldn't export the Log: ${messageOf(e)}`);
        }
        setBusy(false);
    };
    return { busy, error, run: () => void run() };
}

/** Search, Export and Clear, which asks first. */
function Toolbar({
    query,
    onSearch,
    exporting,
}: {
    query: string;
    onSearch: (query: string) => void;
    exporting: ReturnType<typeof useExport>;
}) {
    const [confirming, setConfirming] = useState(false);
    const cancelRef = useRef<HTMLButtonElement>(null);
    const clearRef = useRef<HTMLButtonElement>(null);
    const askedRef = useRef(false);
    // The focus goes to Cancel, the safe answer, and then back to Clear.
    useLayoutEffect(() => {
        if (confirming) cancelRef.current?.focus();
        else if (askedRef.current) clearRef.current?.focus();
        askedRef.current = confirming;
    }, [confirming]);

    const clear = () => {
        void clearNotifications();
        onSearch("");
        setConfirming(false);
    };

    return (
        <div class="log-toolbar">
            {/* Keyed, so no button of one row becomes one of the other's. */}
            {confirming ? (
                <div class="row" key="confirm">
                    <span class="question">
                        Delete every entry? This can't be undone.
                    </span>
                    <button class="danger" onClick={clear}>
                        Delete
                    </button>
                    {/* Last, where the trash icon was: a double click there can't delete. */}
                    <button
                        ref={cancelRef}
                        onClick={() => setConfirming(false)}
                    >
                        Cancel
                    </button>
                </div>
            ) : (
                <div class="row" key="search">
                    <input
                        type="search"
                        aria-label="Search the Log"
                        placeholder="Search"
                        value={query}
                        onInput={(e) => onSearch(e.currentTarget.value)}
                    />
                    <button
                        class="icon"
                        aria-label="Export the Log"
                        title="Export the Log"
                        disabled={exporting.busy}
                        onClick={exporting.run}
                    >
                        <Download size={20} />
                    </button>
                    <button
                        ref={clearRef}
                        class="icon"
                        aria-label="Clear the Log"
                        title="Clear the Log"
                        onClick={() => setConfirming(true)}
                    >
                        <Trash size={20} />
                    </button>
                </div>
            )}
            {exporting.error && <p class="error">{exporting.error}</p>}
        </div>
    );
}

/** What a read found, and for which query. */
interface Found {
    query: string;
    entries: LogEntry[];
    more: boolean;
}

/** The log; what is shown on a visible page, unsearched, counts as read. */
export function Notifications() {
    // null until the first read is done.
    const [found, setFound] = useState<Found | "unreadable" | null>(null);
    const [query, setQuery] = useState("");
    // Here, not in the toolbar, which goes when the Log is emptied.
    const exporting = useExport();
    // What the next read asks for.
    const wantedRef = useRef({ query: "", limit: PAGE });
    const rereadRef = useRef<() => void>(null);
    useEffect(() => {
        const read = async () => {
            const { query, limit } = wantedRef.current;
            return { query, ...(await loadNotifications(query, limit)) };
        };
        const { refresh, stop } = followLog(read, (reply) => {
            if (!reply) {
                setFound("unreadable");
                return;
            }
            // For an older query: the read for this one follows.
            if (reply.query !== wantedRef.current.query) return;
            const newest = reply.entries[0];
            // Left open in a background tab, it isn't seen; searching, the
            // newest entries may not be among those shown.
            if (
                newest &&
                !reply.query.trim() &&
                document.visibilityState === "visible"
            )
                markNotificationsRead(newest.id);
            setFound(reply);
        });
        rereadRef.current = refresh;
        document.addEventListener("visibilitychange", refresh);
        return () => {
            stop();
            document.removeEventListener("visibilitychange", refresh);
        };
    }, []);

    const search = (next: string) => {
        wantedRef.current = { query: next, limit: PAGE };
        setQuery(next);
        rereadRef.current?.();
    };
    const showMore = () => {
        wantedRef.current.limit += PAGE;
        rereadRef.current?.();
    };

    if (found === null) return null;
    if (found === "unreadable")
        return <p>Can't read the Log in this browser's storage.</p>;
    const { entries, more } = found;
    const searched = found.query.trim() !== "";
    if (entries.length === 0 && !searched) return <p>Nothing logged yet.</p>;
    return (
        <>
            <Toolbar query={query} onSearch={search} exporting={exporting} />
            {entries.length === 0 ? (
                <p>No entries match.</p>
            ) : (
                <ul class="notifications">
                    {entries.map((entry) => (
                        <Entry key={entry.id} entry={entry} />
                    ))}
                </ul>
            )}
            {more && (
                <button class="more" onClick={showMore}>
                    Show more
                </button>
            )}
        </>
    );
}
