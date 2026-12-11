import { useEffect, useState } from "preact/hooks";

import {
    checkDeck,
    type DeckOption,
    link,
    type LinkCheck,
    listDecks,
} from "@/anki/link";
import { readCookie, TOKEN_COOKIE } from "@/bunpro/api";
import type { AnkiLink } from "@/storage";

type Phase =
    | { kind: "loading" }
    | { kind: "failed"; message: string }
    | { kind: "pick"; error?: string }
    | { kind: "checking" }
    | { kind: "result"; check: LinkCheck; error?: string }
    | { kind: "linking" };

export function LinkExisting({
    onDone,
    onCancel,
}: {
    onDone: (link: AnkiLink) => void;
    onCancel: () => void;
}) {
    const [phase, setPhase] = useState<Phase>({ kind: "loading" });
    const [decks, setDecks] = useState<DeckOption[]>([]);
    const [deckId, setDeckId] = useState<number | null>(null);

    const load = () => {
        setPhase({ kind: "loading" });
        if (!readCookie(TOKEN_COOKIE)) {
            setPhase({ kind: "failed", message: "Sign in to Bunpro first." });
            return;
        }
        listDecks().then(
            (found) => {
                setDecks(found);
                setDeckId(
                    (found.find((d) => d.name === "Bunpro") ?? found[0])?.id ??
                        null,
                );
                setPhase({ kind: "pick" });
            },
            (error: unknown) =>
                setPhase({ kind: "failed", message: String(error) }),
        );
    };
    useEffect(load, []);

    const check = () => {
        const deck = decks.find((d) => d.id === deckId);
        if (!deck) return;
        setPhase({ kind: "checking" });
        checkDeck(deck).then(
            (result) => setPhase({ kind: "result", check: result }),
            (error: unknown) =>
                setPhase({ kind: "pick", error: String(error) }),
        );
    };

    const confirm = (result: LinkCheck) => {
        setPhase({ kind: "linking" });
        link(result).then(onDone, (error: unknown) =>
            setPhase({ kind: "result", check: result, error: String(error) }),
        );
    };

    switch (phase.kind) {
        case "loading":
            return <p>Reading decks from Anki…</p>;
        case "checking":
            return <p>Checking the deck in Anki and on Bunpro…</p>;
        case "linking":
            return <p>Linking…</p>;
        case "failed":
            return (
                <>
                    <p class="error">{phase.message}</p>
                    <div class="buttons">
                        <button onClick={onCancel}>Cancel</button>
                        <button class="primary" onClick={load}>
                            Try again
                        </button>
                    </div>
                </>
            );
        case "pick":
            return (
                <>
                    <p>
                        Pick the deck that holds your stubs, e.g. after
                        reinstalling the script or on another computer.
                    </p>
                    <label for="deck">Deck</label>
                    <select
                        id="deck"
                        value={String(deckId)}
                        onChange={(e) =>
                            setDeckId(Number(e.currentTarget.value))
                        }
                    >
                        {decks.map((d) => (
                            <option key={d.id} value={String(d.id)}>
                                {d.name}
                            </option>
                        ))}
                    </select>
                    {phase.error && <p class="error">{phase.error}</p>}
                    <div class="buttons">
                        <button onClick={onCancel}>Cancel</button>
                        <button
                            class="primary"
                            disabled={deckId === null}
                            onClick={check}
                        >
                            Check
                        </button>
                    </div>
                </>
            );
        case "result":
            return (
                <Result
                    check={phase.check}
                    error={phase.error}
                    onBack={() => setPhase({ kind: "pick" })}
                    onLink={() => confirm(phase.check)}
                />
            );
    }
}

function Result({
    check,
    error,
    onBack,
    onLink,
}: {
    check: LinkCheck;
    error?: string;
    onBack: () => void;
    onLink: () => void;
}) {
    const blocked = check.problems.length > 0;
    return (
        <>
            {blocked ? (
                <ul class="error">
                    {check.problems.map((p, i) => (
                        <li key={i}>{p}</li>
                    ))}
                </ul>
            ) : (
                <ul>
                    <li>
                        Deck <b>{check.deck.name}</b>: {check.stubCount} stubs,
                        note type <b>{check.noteType?.name}</b>
                    </li>
                    <li>
                        Bunpro: {check.found}/{check.stubCount} reviews found
                        {check.recoveries.length > 0 &&
                            `, ${check.recoveries.length} to update (item re-added on Bunpro)`}
                        {check.missing.length > 0 &&
                            `, ${check.missing.length} missing`}
                    </li>
                </ul>
            )}
            {check.warnings.length > 0 && (
                <div class="note">
                    <ul>
                        {check.warnings.map((w, i) => (
                            <li key={i}>{w}</li>
                        ))}
                    </ul>
                </div>
            )}
            {check.missing.length > 0 && (
                <details>
                    <summary>Stubs without a review</summary>
                    <p class="hint">
                        {check.missing.map((m) => m.name).join(", ")}
                    </p>
                </details>
            )}
            {check.recoveries.length > 0 && (
                <p class="hint">
                    Linking also updates the ReviewId of{" "}
                    {check.recoveries.length} stub
                    {check.recoveries.length === 1 ? "" : "s"} to the item's
                    current review. Close Anki's Browser and editor first.
                </p>
            )}
            {error && <p class="error">{error}</p>}
            <div class="buttons">
                <button onClick={onBack}>Back</button>
                <button class="primary" disabled={blocked} onClick={onLink}>
                    Link
                </button>
            </div>
        </>
    );
}
