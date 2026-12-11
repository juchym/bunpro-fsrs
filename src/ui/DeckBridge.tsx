/**
 * "Bridge deck to Anki" on Bunpro deck pages: stubs for the deck's started
 * items, once; or unbridge the deck (delete its items' stubs).
 */
import { useEffect, useState } from "preact/hooks";

import {
    ankiToday,
    type BulkResult,
    bridgedItems,
    createStubs,
    deleteStubs,
    planStub,
    readLinkedPreset,
    type StubEntry,
    type StubNote,
} from "@/anki/stubs";
import { type DeckInfo, fetchDeck, fetchDeckItems } from "@/bunpro/decks";
import { fetchReviewsFor } from "@/bunpro/items";
import { loadLink, onLinkChanged } from "@/storage";

import { openSettings } from "./dialog";

interface Summary {
    deck: DeckInfo;
    deckName: string;
    items: number;
    started: number;
    /** Stubs of the deck's items (started or not): what unbridging deletes. */
    stubs: StubNote[];
    entries: StubEntry[];
    mastered: number;
    masterPlus: number;
}

type State =
    | { kind: "idle" }
    | { kind: "checking"; step: string }
    | { kind: "error"; message: string }
    | { kind: "summary"; summary: Summary }
    | { kind: "bridging"; done: number; total: number }
    | { kind: "done"; deck: DeckInfo; result: BulkResult }
    | { kind: "confirm-unbridge"; summary: Summary }
    | { kind: "unbridging"; total: number }
    | { kind: "unbridged"; deck: DeckInfo; count: number };

export function DeckBridge({ code }: { code: string }) {
    const [state, setState] = useState<State>({ kind: "idle" });
    // A new link (Settings) makes any summary stale: start over.
    useEffect(() => onLinkChanged(() => setState({ kind: "idle" })), []);

    const check = () => {
        const link = loadLink();
        if (!link) return openSettings();
        setState({ kind: "checking", step: "Reading the deck…" });
        (async () => {
            const presetP = readLinkedPreset(link);
            const deck = await fetchDeck(code);
            const items = await fetchDeckItems(code, (done, units) =>
                setState({
                    kind: "checking",
                    step: `Reading the deck: unit ${Math.min(done + 1, units)} of ${units}…`,
                }),
            );
            setState({ kind: "checking", step: "Reading your reviews…" });
            const reviews = await fetchReviewsFor(items);
            setState({ kind: "checking", step: "Checking Anki…" });
            const [bridged, { deckName, config }, today] = await Promise.all([
                bridgedItems(link),
                presetP,
                ankiToday(),
            ]);

            const reviewOf = new Map(
                reviews.map((r) => [
                    `${r.reviewableType}:${r.reviewableId}`,
                    r,
                ]),
            );
            const entries: StubEntry[] = [];
            const stubs: StubNote[] = [];
            let started = 0;
            const now = Date.now();
            // A deck can list an item twice (in two units): count it once.
            const seen = new Set<string>();
            for (const item of items) {
                const key = `${item.type}:${item.id}`;
                if (seen.has(key)) continue;
                seen.add(key);
                const stub = bridged.get(key);
                if (stub) stubs.push(stub);
                const review = reviewOf.get(key);
                if (!review) continue;
                started++;
                if (stub) continue;
                entries.push({
                    item,
                    review,
                    plan: planStub(review, config, today, now),
                });
            }
            setState({
                kind: "summary",
                summary: {
                    deck,
                    deckName,
                    items: seen.size,
                    started,
                    stubs,
                    entries,
                    mastered: entries.filter((e) => e.plan.mastered).length,
                    masterPlus: entries.filter(
                        (e) => e.review.recurringMastered,
                    ).length,
                },
            });
        })().catch((error: unknown) =>
            setState({ kind: "error", message: String(error) }),
        );
    };

    const bridge = (summary: Summary) => {
        const link = loadLink();
        if (!link) return openSettings();
        const total = summary.entries.length;
        setState({ kind: "bridging", done: 0, total });
        createStubs(link, summary.entries, (done) =>
            setState({ kind: "bridging", done, total }),
        ).then(
            (result) => setState({ kind: "done", deck: summary.deck, result }),
            (error: unknown) =>
                setState({ kind: "error", message: String(error) }),
        );
    };

    const unbridge = (summary: Summary) => {
        setState({ kind: "unbridging", total: summary.stubs.length });
        deleteStubs(summary.stubs).then(
            () =>
                setState({
                    kind: "unbridged",
                    deck: summary.deck,
                    count: summary.stubs.length,
                }),
            (error: unknown) =>
                setState({ kind: "error", message: String(error) }),
        );
    };

    switch (state.kind) {
        case "idle":
            return (
                <button onClick={check}>
                    {loadLink() ? "Bridge deck to Anki" : "Set up Bunpro FSRS"}
                </button>
            );
        case "checking":
            return <button disabled>{state.step}</button>;
        case "error":
            return (
                <div class="panel">
                    <p class="error">{state.message}</p>
                    <div class="buttons">
                        <button onClick={() => setState({ kind: "idle" })}>
                            Close
                        </button>
                        <button onClick={check}>Try again</button>
                    </div>
                </div>
            );
        case "summary":
            return (
                <SummaryPanel
                    summary={state.summary}
                    onCancel={() => setState({ kind: "idle" })}
                    onBridge={() => bridge(state.summary)}
                    onUnbridge={() =>
                        setState({
                            kind: "confirm-unbridge",
                            summary: state.summary,
                        })
                    }
                />
            );
        case "confirm-unbridge": {
            const { summary } = state;
            const n = summary.stubs.length;
            return (
                <div class="panel">
                    <h3>Unbridge {summary.deck.title}</h3>
                    <p>
                        Deletes {n} stub{n === 1 ? "" : "s"} in Anki, with
                        {n === 1 ? " its" : " their"} review history. Bunpro
                        keeps the items where they are and schedules them itself
                        from now on; mastered items stay mastered.
                    </p>
                    <p class="hint">
                        Items in other decks are unbridged too if they're in
                        this one: a stub belongs to the item, not the deck.
                        Close Anki's Browser and editor first.
                    </p>
                    <div class="buttons">
                        <button
                            onClick={() =>
                                setState({ kind: "summary", summary })
                            }
                        >
                            Cancel
                        </button>
                        <button
                            class="primary"
                            onClick={() => unbridge(summary)}
                        >
                            Delete {n} stub{n === 1 ? "" : "s"}
                        </button>
                    </div>
                </div>
            );
        }
        case "unbridging":
            return <button disabled>Deleting {state.total} stubs…</button>;
        case "unbridged":
            return (
                <div class="panel">
                    <h3>{state.deck.title}</h3>
                    <p>
                        Unbridged {state.count} item
                        {state.count === 1 ? "" : "s"}.
                    </p>
                    <div class="buttons">
                        <button onClick={() => setState({ kind: "idle" })}>
                            Close
                        </button>
                    </div>
                </div>
            );
        case "bridging":
            return (
                <button disabled>
                    Bridging {state.done} of {state.total}…
                </button>
            );
        case "done":
            return (
                <div class="panel">
                    <h3>{state.deck.title}</h3>
                    <p>
                        Bridged {state.result.created} item
                        {state.result.created === 1 ? "" : "s"}.
                    </p>
                    {state.result.failed.length > 0 && (
                        <details>
                            <summary class="error">
                                {state.result.failed.length} failed
                            </summary>
                            <ul>
                                {state.result.failed.map((f, i) => (
                                    <li key={i}>
                                        {f.title}: {f.reason}
                                    </li>
                                ))}
                            </ul>
                        </details>
                    )}
                    <div class="buttons">
                        <button onClick={() => setState({ kind: "idle" })}>
                            Close
                        </button>
                    </div>
                </div>
            );
    }
}

function SummaryPanel({
    summary: s,
    onCancel,
    onBridge,
    onUnbridge,
}: {
    summary: Summary;
    onCancel: () => void;
    onBridge: () => void;
    onUnbridge: () => void;
}) {
    const toBridge = s.entries.length;
    return (
        <div class="panel">
            <h3>Bridge {s.deck.title} to Anki</h3>
            <table>
                <tbody>
                    <tr>
                        <th>Items</th>
                        <td>{s.items}</td>
                    </tr>
                    <tr>
                        <th>In your reviews</th>
                        <td>{s.started}</td>
                    </tr>
                    <tr>
                        <th>In Anki</th>
                        <td>{s.stubs.length}</td>
                    </tr>
                    <tr>
                        <th>To bridge</th>
                        <td>
                            <b>{toBridge}</b>
                        </td>
                    </tr>
                </tbody>
            </table>
            <p class="hint">
                Items you haven't started are skipped; bridging is a one-off, so
                bridge the deck again after learning more of it.
            </p>
            {s.mastered > 0 && (
                <p class="hint">
                    {s.mastered} mastered: their stubs are due one interval (730
                    d) from now.
                </p>
            )}
            {s.masterPlus > 0 && (
                <p class="hint">
                    {s.masterPlus} Master+ review{s.masterPlus === 1 ? "" : "s"}
                    : once mastered, they come back on Bunpro's own schedule
                    (not tested with the bridge).
                </p>
            )}
            <p class="hint">
                Deck: {s.deckName}. Close Anki's Browser and editor first.
            </p>
            <div class="buttons">
                <button onClick={onCancel}>Cancel</button>
                {s.stubs.length > 0 && (
                    <button onClick={onUnbridge}>Unbridge…</button>
                )}
                <button
                    class="primary"
                    disabled={toBridge === 0}
                    onClick={onBridge}
                >
                    {toBridge === 0
                        ? "Nothing to bridge"
                        : `Bridge ${toBridge} item${toBridge === 1 ? "" : "s"}`}
                </button>
            </div>
        </div>
    );
}
