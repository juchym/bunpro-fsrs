/**
 * "Bridge deck to Anki" on Bunpro deck pages: stubs for the deck's started
 * items, once; or unbridge the deck (delete its items' stubs).
 */
import { Link, LinkBroken, LinkOff, type LucideIcon } from "lucide-preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";

import {
    ankiDay,
    type BulkResult,
    bridgedItems,
    planStub,
    readLinkedPreset,
    type StubEntry,
    type StubNote,
} from "@/anki/stubs";
import { bridgeDeck, unbridge as unbridgeStubs } from "@/bridge/bridgeItems";
import { type DeckInfo, fetchDeck, fetchDeckItems } from "@/bunpro/decks";
import { accountMismatch, intervalModifier } from "@/bunpro/account";
import { fetchReviewsFor, itemKey } from "@/bunpro/items";
import { loadLink, onLinkChanged, stageRule } from "@/storage";

import { openSettings } from "./dialog";
import {
    CLOSE_ANKI,
    Failed,
    Panel,
    RowButton,
    type RowProps,
    useMark,
} from "./kit";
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
    /** Started items without a stub that Bunpro schedules with its own FSRS. */
    fsrs: number;
}

type State =
    | { kind: "idle" }
    | { kind: "checking"; step: string }
    | { kind: "error"; message: string; open: boolean }
    | { kind: "summary"; summary: Summary; open: boolean }
    | { kind: "bridging"; done: number; total: number }
    | {
          kind: "finished";
          deck: DeckInfo;
          text: string;
          failed?: BulkResult["failed"];
          open: boolean;
      }
    | { kind: "confirm-unbridge"; summary: Summary; open: boolean }
    | { kind: "unbridging"; total: number };

/** An open panel put away: an error stays for Try again, the rest starts over. */
function closePanel(state: State): State {
    if (!("open" in state) || !state.open) return state;
    return state.kind === "error"
        ? { ...state, open: false }
        : { kind: "idle" };
}

export function DeckBridge({
    code,
    rowOpen = true,
    onMark,
}: { code: string } & RowProps) {
    const [state, setState] = useState<State>({ kind: "idle" });
    useMark(state.kind === "error" ? "error" : null, onMark);
    // A ref: requests that end later open their panel only on a row still out.
    const rowOpenRef = useRef(rowOpen);
    useLayoutEffect(() => {
        rowOpenRef.current = rowOpen;
        if (!rowOpen) setState(closePanel);
    }, [rowOpen]);
    const fail = (message: string) =>
        setState({ kind: "error", message, open: rowOpenRef.current });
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
                fail(mismatch);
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
            let fsrs = 0;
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
                if (review.fsrs) {
                    fsrs++;
                    continue;
                }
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
                open: rowOpenRef.current,
                summary: {
                    deck,
                    deckName,
                    items: seen.size,
                    started,
                    stubs,
                    entries,
                    mastered: entries.filter((e) => e.plan.mastered).length,
                    fsrs,
                },
            });
        })().catch((error: unknown) => fail(String(error)));
    };

    const bridge = (summary: Summary) => {
        const link = loadLink();
        if (!link) {
            openSettings();
            return;
        }
        const total = summary.entries.length;
        setState({ kind: "bridging", done: 0, total });
        bridgeDeck(link, summary.deck.title, summary.entries, (done) =>
            setState({ kind: "bridging", done, total }),
        ).then(
            ({ text, failed }) =>
                setState({
                    kind: "finished",
                    deck: summary.deck,
                    text,
                    failed,
                    open: rowOpenRef.current,
                }),
            (error: unknown) => fail(String(error)),
        );
    };

    const unbridge = (summary: Summary) => {
        setState({ kind: "unbridging", total: summary.stubs.length });
        unbridgeStubs(summary.deck.title, summary.stubs).then(
            () =>
                setState({
                    kind: "finished",
                    deck: summary.deck,
                    text: `Unbridged ${plural(summary.stubs.length, "item")}.`,
                    open: rowOpenRef.current,
                }),
            (error: unknown) => fail(String(error)),
        );
    };

    const close = () => setState(closePanel);
    switch (state.kind) {
        case "idle":
            // Unlinked, the row's Settings button and the indicator say so.
            return loadLink() ? (
                <RowButton
                    icon={Link}
                    label="Bridge deck to Anki"
                    onClick={check}
                />
            ) : null;
        case "checking":
            return <Progress icon={Link} text={state.step} />;
        case "unbridging":
            return (
                <Progress
                    icon={LinkOff}
                    text={`Deleting ${state.total} stubs…`}
                />
            );
        case "bridging":
            return (
                <Progress
                    icon={Link}
                    text={`Bridging ${state.done} of ${state.total}…`}
                />
            );
        case "error":
        case "summary":
        case "confirm-unbridge":
        case "finished": {
            const failed = state.kind === "error";
            return (
                <>
                    <RowButton
                        icon={failed ? LinkBroken : Link}
                        label={failed ? "Bridge error" : "Bridge deck to Anki"}
                        title={failed ? state.message : undefined}
                        onClick={() =>
                            setState(
                                state.open
                                    ? closePanel(state)
                                    : { ...state, open: true },
                            )
                        }
                    />
                    {state.open && panel(state)}
                </>
            );
        }
    }

    function panel(state: Extract<State, { open: boolean }>) {
        switch (state.kind) {
            case "error":
                return (
                    <Panel onClose={close}>
                        <Failed message={state.message} onRetry={check} />
                    </Panel>
                );
            case "summary":
                return (
                    <SummaryPanel
                        summary={state.summary}
                        onClose={close}
                        onBridge={() => bridge(state.summary)}
                        onUnbridge={() =>
                            setState({ ...state, kind: "confirm-unbridge" })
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
                                        setState({ ...state, kind: "summary" })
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
                            Items that are also in other decks are unbridged
                            too. {CLOSE_ANKI}
                        </p>
                    </Panel>
                );
            }
            case "finished":
                return (
                    <Panel title={state.deck.title} onClose={close}>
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
}

/** A disabled row button that shows its words too: the count matters. */
function Progress({ icon, text }: { icon: LucideIcon; text: string }) {
    return (
        <RowButton icon={icon} label={text} disabled>
            <span>{text}</span>
        </RowButton>
    );
}

function SummaryPanel({
    summary: s,
    onClose,
    onBridge,
    onUnbridge,
}: {
    summary: Summary;
    onClose: () => void;
    onBridge: () => void;
    onUnbridge: () => void;
}) {
    const toBridge = s.entries.length;
    return (
        <Panel
            title={`Bridge ${s.deck.title} to Anki`}
            onClose={onClose}
            buttons={
                <>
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
                    {s.mastered} mastered: they come back in about 730 days.
                </p>
            )}
            {s.fsrs > 0 && (
                <p class="hint">
                    {s.fsrs} scheduled by Bunpro's own FSRS: not bridged.
                </p>
            )}
            <p class="hint">
                Deck: {s.deckName}. {CLOSE_ANKI}
            </p>
        </Panel>
    );
}
