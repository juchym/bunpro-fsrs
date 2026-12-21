/**
 * "Bridge deck to Anki" on Bunpro deck pages: stubs for the deck's started
 * items, once; or unbridge the deck (delete its items' stubs).
 */
import { useEffect, useState } from "preact/hooks";

import {
    ankiDay,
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
import { accountMismatch, intervalModifier } from "@/bunpro/account";
import { fetchReviewsFor, itemKey } from "@/bunpro/items";
import { loadLink, onLinkChanged, stageRule } from "@/storage";

import { openSettings } from "./dialog";
import { CLOSE_ANKI, Failed, Panel } from "./kit";
import { plural } from "@/util";

interface Summary {
    deck: DeckInfo;
    deckName: string;
    items: number;
    started: number;
    /** Stubs of the deck's items (started or not): what unbridging deletes. */
    stubs: StubNote[];
    entries: StubEntry[];
    mastered: number;
}

type State =
    | { kind: "idle" }
    | { kind: "checking"; step: string }
    | { kind: "error"; message: string }
    | { kind: "summary"; summary: Summary }
    | { kind: "bridging"; done: number; total: number }
    | {
          kind: "finished";
          deck: DeckInfo;
          text: string;
          failed?: BulkResult["failed"];
      }
    | { kind: "confirm-unbridge"; summary: Summary }
    | { kind: "unbridging"; total: number };

export function DeckBridge({ code }: { code: string }) {
    const [state, setState] = useState<State>({ kind: "idle" });
    // A new link (Settings) makes any summary stale: start over.
    useEffect(() => onLinkChanged(() => setState({ kind: "idle" })), []);

    const check = () => {
        const link = loadLink();
        if (!link) {
            openSettings();
            return;
        }
        setState({ kind: "checking", step: "Reading the deck…" });
        (async () => {
            const mismatch = await accountMismatch(link);
            if (mismatch) {
                setState({ kind: "error", message: mismatch });
                return;
            }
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
            const [bridged, { deckName, config }, today, grammar, vocab] =
                await Promise.all([
                    bridgedItems(link),
                    presetP,
                    ankiDay(),
                    intervalModifier("GrammarPoint"),
                    intervalModifier("Vocab"),
                ]);
            const modifier = { GrammarPoint: grammar, Vocab: vocab };

            const reviewOf = new Map(reviews.map((r) => [itemKey(r.item), r]));
            const entries: StubEntry[] = [];
            const stubs: StubNote[] = [];
            let started = 0;
            const now = Date.now();
            const rule = stageRule.load();
            // A deck can list an item twice (in two units): count it once.
            const seen = new Set<string>();
            for (const item of items) {
                const key = itemKey(item);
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
                    plan: planStub(
                        review,
                        config,
                        today,
                        modifier[item.type],
                        rule,
                        now,
                    ),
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
                },
            });
        })().catch((error: unknown) =>
            setState({ kind: "error", message: String(error) }),
        );
    };

    const bridge = (summary: Summary) => {
        const link = loadLink();
        if (!link) {
            openSettings();
            return;
        }
        const total = summary.entries.length;
        setState({ kind: "bridging", done: 0, total });
        createStubs(link, summary.entries, (done) =>
            setState({ kind: "bridging", done, total }),
        ).then(
            ({ created, failed }) =>
                setState({
                    kind: "finished",
                    deck: summary.deck,
                    text: `Bridged ${plural(created, "item")}.`,
                    failed,
                }),
            (error: unknown) =>
                setState({ kind: "error", message: String(error) }),
        );
    };

    const unbridge = (summary: Summary) => {
        setState({ kind: "unbridging", total: summary.stubs.length });
        deleteStubs(summary.stubs).then(
            () =>
                setState({
                    kind: "finished",
                    deck: summary.deck,
                    text: `Unbridged ${plural(summary.stubs.length, "item")}.`,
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
                <Panel>
                    <Failed
                        message={state.message}
                        onRetry={check}
                        onCancel={() => setState({ kind: "idle" })}
                        cancel="Close"
                    />
                </Panel>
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
                <Panel
                    title={`Unbridge ${summary.deck.title}`}
                    buttons={
                        <>
                            <button
                                onClick={() =>
                                    setState({ kind: "summary", summary })
                                }
                            >
                                Cancel
                            </button>
                            <button
                                class="danger"
                                onClick={() => unbridge(summary)}
                            >
                                Delete {plural(n, "stub")}
                            </button>
                        </>
                    }
                >
                    <p>
                        Deletes {plural(n, "stub")} and{" "}
                        {n === 1 ? "its" : "their"} review history. Bunpro
                        schedules the items itself again; mastered ones stay
                        mastered.
                    </p>
                    <p class="hint">
                        Items that are also in other decks are unbridged too.{" "}
                        {CLOSE_ANKI}
                    </p>
                </Panel>
            );
        }
        case "unbridging":
            return <button disabled>Deleting {state.total} stubs…</button>;
        case "bridging":
            return (
                <button disabled>
                    Bridging {state.done} of {state.total}…
                </button>
            );
        case "finished":
            return (
                <Panel
                    title={state.deck.title}
                    buttons={
                        <button onClick={() => setState({ kind: "idle" })}>
                            Close
                        </button>
                    }
                >
                    <p>{state.text}</p>
                    {state.failed && state.failed.length > 0 && (
                        <details>
                            <summary class="error">
                                {state.failed.length} failed
                            </summary>
                            <ul>
                                {state.failed.map((f, i) => (
                                    <li key={i}>
                                        {f.title}: {f.reason}
                                    </li>
                                ))}
                            </ul>
                        </details>
                    )}
                </Panel>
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
        <Panel
            title={`Bridge ${s.deck.title} to Anki`}
            buttons={
                <>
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
                            : `Bridge ${plural(toBridge, "item")}`}
                    </button>
                </>
            }
        >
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
                Only items you've started are bridged. Bridge the deck again
                after learning more of it.
            </p>
            {s.mastered > 0 && (
                <p class="hint">
                    {s.mastered} mastered: they come back in 730 days.
                </p>
            )}
            <p class="hint">
                Deck: {s.deckName}. {CLOSE_ANKI}
            </p>
        </Panel>
    );
}
