import { useEffect, useState } from "preact/hooks";

import {
    type AnkiState,
    type CreateOptions,
    type Preset,
    createNew,
    preflight,
    validate,
} from "@/anki/setup";
import { countStubs, deleteAllStubs } from "@/anki/stubs";
import { type MakeDueReport, lastMakeDueRun, makeDue } from "@/bridge/makeDue";
import { readCookie, TOKEN_COOKIE } from "@/bunpro/api";
import { masterPlusWarning } from "@/bunpro/settings";
import {
    type AnkiLink,
    type AutoBridge,
    clearLink,
    loadAutoBridge,
    loadLink,
    saveAutoBridge,
    saveLink,
} from "@/storage";

import { LinkExisting } from "./LinkExisting";

const DEFAULTS = {
    deckName: "Bunpro",
    noteTypeName: "Bunpro stub",
    desiredRetention: 0.9,
};

/** Rounded to the field's step: Anki may store e.g. 0.8500000238. */
const retentionOf = (preset: Preset) =>
    Math.round(preset.desiredRetention * 100) / 100;

export function Settings({ onClose }: { onClose: () => void }) {
    const [link, setLink] = useState<AnkiLink | null>(loadLink);
    const [settingUp, setSettingUp] = useState(link === null);
    const [unlinking, setUnlinking] = useState(false);

    return (
        <>
            <h2>Bunpro FSRS</h2>
            {settingUp ? (
                <Setup
                    onDone={(created) => {
                        saveLink(created);
                        setLink(created);
                        setSettingUp(false);
                    }}
                    onCancel={link ? () => setSettingUp(false) : onClose}
                />
            ) : link && unlinking ? (
                <Unlink
                    link={link}
                    onDone={() => {
                        setUnlinking(false);
                        setLink(null);
                        setSettingUp(true);
                    }}
                    onCancel={() => setUnlinking(false)}
                />
            ) : (
                link && (
                    <>
                        <LinkInfo link={link} />
                        <DueCheck />
                        <AutoBridgeSettings />
                        <div class="buttons">
                            <button onClick={() => setUnlinking(true)}>
                                Unlink…
                            </button>
                            <button onClick={() => setSettingUp(true)}>
                                Set up again
                            </button>
                            <button class="primary" onClick={onClose}>
                                Close
                            </button>
                        </div>
                    </>
                )
            )}
        </>
    );
}

/** Forget the linked deck, keeping or deleting its stubs. */
function Unlink({
    link,
    onDone,
    onCancel,
}: {
    link: AnkiLink;
    onDone: () => void;
    onCancel: () => void;
}) {
    const [count, setCount] = useState<number | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        countStubs(link).then(setCount, (e: unknown) => setError(String(e)));
    }, [link]);

    const unlink = async (deleteStubs: boolean) => {
        setBusy(true);
        setError(null);
        try {
            if (deleteStubs) await deleteAllStubs(link);
            clearLink();
            onDone();
        } catch (e) {
            setError(String(e));
            setBusy(false);
        }
    };

    const stubs =
        count === null
            ? "its stubs"
            : `its ${count} stub${count === 1 ? "" : "s"}`;
    return (
        <>
            <p>
                Unlink deck <b>{link.deckName}</b>: the script stops forwarding
                answers and making items due, and Bunpro schedules every item
                itself from where it is now (mastered items stay mastered).
            </p>
            <p class="hint">
                Keep the stubs to pick up where you left off when you link the
                deck again (Link existing); answers given on Bunpro meanwhile
                won't be in Anki. Or delete {stubs} with their review history.
                The deck, its preset and the note type stay in Anki either way,
                so Link existing can link the deck again later. Close Anki's
                Browser and editor first.
            </p>
            {error && <p class="error">{error}</p>}
            <div class="buttons">
                <button disabled={busy} onClick={onCancel}>
                    Cancel
                </button>
                <button
                    class="primary"
                    disabled={busy}
                    onClick={() => void unlink(false)}
                >
                    Unlink, keep stubs
                </button>
                <button
                    disabled={busy || count === null}
                    onClick={() => void unlink(true)}
                >
                    {busy
                        ? "Unlinking…"
                        : `Unlink and delete ${count ?? "…"} stub${count === 1 ? "" : "s"}`}
                </button>
            </div>
        </>
    );
}

interface SetupProps {
    onDone: (link: AnkiLink) => void;
    onCancel: () => void;
}

function Setup(props: SetupProps) {
    const [path, setPath] = useState<"create" | "link">("create");
    return (
        <>
            <div class="tabs" role="tablist">
                <button
                    role="tab"
                    aria-selected={path === "create"}
                    onClick={() => setPath("create")}
                >
                    Create new
                </button>
                <button
                    role="tab"
                    aria-selected={path === "link"}
                    onClick={() => setPath("link")}
                >
                    Link existing
                </button>
            </div>
            {path === "create" ? (
                <CreateNew {...props} />
            ) : (
                <LinkExisting {...props} />
            )}
        </>
    );
}

export function LinkInfo({ link }: { link: AnkiLink }) {
    return (
        <>
            <p>
                Linked to deck <b>{link.deckName}</b> (
                <code>did:{link.deckId}</code>) and note type{" "}
                <b>{link.noteTypeName}</b> (<code>mid:{link.noteTypeId}</code>).
            </p>
            <p class="hint">
                Renaming them in Anki is fine; deleting them breaks the link.
                Don't study this deck in Anki (its daily limits start at 0 to
                keep it out of your queue): answers come from Bunpro. Steps,
                retention and FSRS parameters are yours to change.
            </p>
        </>
    );
}

/** Checkboxes for bridging new lessons automatically, per item type. */
function AutoBridgeSettings() {
    const [value, setValue] = useState<AutoBridge>(loadAutoBridge);
    const toggle = (type: keyof AutoBridge) => {
        const next = { ...value, [type]: !value[type] };
        saveAutoBridge(next);
        setValue(next);
    };
    return (
        <div class="auto-bridge">
            <p>Bridge new lessons automatically:</p>
            <label class="check">
                <input
                    type="checkbox"
                    checked={value.GrammarPoint}
                    onChange={() => toggle("GrammarPoint")}
                />{" "}
                Grammar
            </label>
            <label class="check">
                <input
                    type="checkbox"
                    checked={value.Vocab}
                    onChange={() => toggle("Vocab")}
                />{" "}
                Vocab
            </label>
            <p class="hint">
                Each item you learn on Bunpro gets its stub right after its
                lesson answer. Items learned earlier stay as they are: bridge
                them from their page or deck.
            </p>
        </div>
    );
}

function ago(ms: number): string {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return `${s} s ago`;
    const m = Math.round(s / 60);
    if (m < 60) return `${m} min ago`;
    const h = Math.round(m / 60);
    return h < 24 ? `${h} h ago` : `${Math.round(h / 24)} d ago`;
}

/** Last check (shared by all tabs) and a button to check at once. */
function DueCheck() {
    const [last, setLast] = useState(lastMakeDueRun);
    const [now, setNow] = useState(Date.now);
    const [checking, setChecking] = useState(false);
    const [reports, setReports] = useState<MakeDueReport[]>([]);

    useEffect(() => {
        const timer = setInterval(() => {
            setNow(Date.now());
            setLast(lastMakeDueRun());
        }, 1000);
        return () => clearInterval(timer);
    }, []);

    const check = async () => {
        setChecking(true);
        setReports([]);
        setReports(await makeDue({ manual: true, quiet: true }));
        setLast(lastMakeDueRun());
        setNow(Date.now());
        setChecking(false);
    };

    return (
        <div class="due-check">
            <p>
                Due items last checked: {last ? ago(now - last) : "not yet"}.{" "}
                <button disabled={checking} onClick={() => void check()}>
                    {checking ? "Checking…" : "Check now"}
                </button>
            </p>
            {reports.map((r, i) => (
                <p key={i} class={r.kind === "warn" ? "error" : "hint"}>
                    {r.text}
                </p>
            ))}
        </div>
    );
}

type Phase =
    | { kind: "checking" }
    | { kind: "failed"; message: string }
    | { kind: "form"; state: AnkiState; problems: string[] }
    | { kind: "creating"; log: string[] }
    | { kind: "error"; message: string; log: string[] };

function CreateNew({ onDone, onCancel }: SetupProps) {
    const [phase, setPhase] = useState<Phase>({ kind: "checking" });
    const [options, setOptions] = useState<CreateOptions>({
        ...DEFAULTS,
        clonePresetId: 1,
    });
    const choosePreset = (preset: Preset) =>
        setOptions((o) => ({
            ...o,
            clonePresetId: preset.id,
            desiredRetention: retentionOf(preset),
        }));

    const [masterPlus, setMasterPlus] = useState<string | null>(null);

    const check = () => {
        setPhase({ kind: "checking" });
        masterPlusWarning().then(setMasterPlus, () => setMasterPlus(null));
        if (!readCookie(TOKEN_COOKIE)) {
            setPhase({ kind: "failed", message: "Sign in to Bunpro first." });
            return;
        }
        preflight().then(
            (state) => {
                // Default preset (ID 1) if it's in use, else the first one.
                const clone =
                    state.presets.find((p) => p.id === 1) ?? state.presets[0];
                if (clone) choosePreset(clone);
                setPhase({ kind: "form", state, problems: [] });
            },
            (error: unknown) =>
                setPhase({ kind: "failed", message: String(error) }),
        );
    };
    useEffect(check, []);

    if (phase.kind === "checking") return <p>Checking Anki…</p>;
    if (phase.kind === "failed") {
        return (
            <>
                <p class="error">{phase.message}</p>
                <div class="buttons">
                    <button onClick={onCancel}>Cancel</button>
                    <button class="primary" onClick={check}>
                        Try again
                    </button>
                </div>
            </>
        );
    }
    if (phase.kind === "creating" || phase.kind === "error") {
        return (
            <>
                <ul class="log">
                    {phase.log.map((line, i) => (
                        <li key={i}>{line}</li>
                    ))}
                </ul>
                {phase.kind === "creating" ? (
                    <p>Working…</p>
                ) : (
                    <>
                        <p class="error">{phase.message}</p>
                        <div class="buttons">
                            <button onClick={onCancel}>Close</button>
                            <button class="primary" onClick={check}>
                                Start over
                            </button>
                        </div>
                    </>
                )}
            </>
        );
    }

    const { state, problems } = phase;
    const set = <K extends keyof CreateOptions>(
        key: K,
        value: CreateOptions[K],
    ) => setOptions((o) => ({ ...o, [key]: value }));

    const submit = async (event: Event) => {
        event.preventDefault();
        try {
            const found = await validate(options, state);
            if (found.length > 0) {
                setPhase({ kind: "form", state, problems: found });
                return;
            }
        } catch (error) {
            setPhase({ kind: "form", state, problems: [String(error)] });
            return;
        }
        const log: string[] = [];
        const append = (line: string) => {
            log.push(line);
            setPhase({ kind: "creating", log: [...log] });
        };
        setPhase({ kind: "creating", log });
        try {
            onDone(await createNew(options, state, append));
        } catch (error) {
            setPhase({ kind: "error", message: String(error), log: [...log] });
        }
    };

    return (
        <form onSubmit={(event) => void submit(event)}>
            <p class="note">
                Close Anki's Browser and any editor windows before continuing.
            </p>
            <p>Creates a new deck, preset and note type for the stub cards.</p>

            <label for="deck">Deck name</label>
            <input
                id="deck"
                value={options.deckName}
                onInput={(e) => set("deckName", e.currentTarget.value)}
            />
            <p class="hint">
                Must be new or empty. Can be a subdeck, e.g.{" "}
                <code>Japanese::Bunpro</code>. The preset gets the same name.
            </p>

            <label for="notetype">Note type name</label>
            <input
                id="notetype"
                value={options.noteTypeName}
                onInput={(e) => set("noteTypeName", e.currentTarget.value)}
            />

            <label for="clone">Clone preset</label>
            <select
                id="clone"
                value={String(options.clonePresetId)}
                onChange={(e) => {
                    const id = Number(e.currentTarget.value);
                    const preset = state.presets.find((p) => p.id === id);
                    if (preset) choosePreset(preset);
                }}
            >
                {state.presets.map((p) => (
                    <option key={p.id} value={String(p.id)}>
                        {p.name}
                    </option>
                ))}
            </select>
            <p class="hint">
                Copies its FSRS parameters and retention, with a 3-minute
                learning step, a 10-minute relearning step and daily limits of 0
                to start. Change them in Anki as you like; optimise the
                parameters after a few months of reviews.
            </p>

            <label for="retention">Desired retention</label>
            <input
                id="retention"
                type="number"
                min="0.7"
                max="0.99"
                step="0.01"
                value={String(options.desiredRetention)}
                onInput={(e) =>
                    set("desiredRetention", e.currentTarget.valueAsNumber)
                }
            />

            {masterPlus && (
                <div class="note">
                    <p>{masterPlus}</p>
                </div>
            )}

            {problems.length > 0 && (
                <ul class="error">
                    {problems.map((p, i) => (
                        <li key={i}>{p}</li>
                    ))}
                </ul>
            )}

            <div class="buttons">
                <button type="button" onClick={onCancel}>
                    Cancel
                </button>
                <button type="submit" class="primary">
                    Create
                </button>
            </div>
        </form>
    );
}
