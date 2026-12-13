import { useEffect, useState } from "preact/hooks";

import {
    type AnkiState,
    type CreateOptions,
    type Preset,
    createNew,
    preflight,
    validate,
} from "@/anki/setup";
import {
    addCountsField,
    countStubs,
    deleteAllStubs,
    hasCountsField,
} from "@/anki/stubs";
import {
    lastSyncRun,
    type SyncReport,
    syncDue,
    syncRunning,
} from "@/bridge/syncDue";
import { signedIn } from "@/bunpro/api";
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

import { Failed } from "./Failed";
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
                        <CountsField link={link} />
                        <SyncCheck />
                        <Caveats />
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
                <b>{link.noteTypeName}</b> (<code>mid:{link.noteTypeId}</code>)
                {link.bunproUsername && (
                    <>
                        , for Bunpro account <b>{link.bunproUsername}</b>
                    </>
                )}
                .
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
            {(
                [
                    ["GrammarPoint", "Grammar"],
                    ["Vocab", "Vocab"],
                ] as const
            ).map(([type, label]) => (
                <label class="check" key={type}>
                    <input
                        type="checkbox"
                        checked={value[type]}
                        onChange={() => toggle(type)}
                    />{" "}
                    {label}
                </label>
            ))}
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

/**
 * Offers to add the counts field to a note type made before 0.1.4: without
 * it, answers given on another device or browser can't reach Anki.
 */
function CountsField({ link }: { link: AnkiLink }) {
    const [state, setState] = useState<
        "checking" | "missing" | "adding" | "added" | "ok" | { error: string }
    >("checking");
    useEffect(() => {
        hasCountsField(link).then(
            (has) => setState(has ? "ok" : "missing"),
            () => setState("ok"), // Anki unreachable: nothing to offer now
        );
    }, [link]);
    const add = () => {
        setState("adding");
        addCountsField(link).then(
            () => setState("added"),
            (e: unknown) => setState({ error: String(e) }),
        );
    };
    if (state === "checking" || state === "ok") return null;
    if (state === "added")
        return (
            <p class="hint">
                Added. The next time you sync Anki it asks for a one-way sync:
                choose to upload from this computer.
            </p>
        );
    return (
        <div>
            <p>
                Answers you give on another device or browser can be sent to
                Anki too, once the note type <b>{link.noteTypeName}</b> has a{" "}
                <code>BunproCounts</code> field.
            </p>
            <p class="hint">
                Adding a field makes Anki ask for a one-way sync to AnkiWeb
                once. Sync Anki on your other devices first, so nothing is lost.
                Close Anki's Browser and editor too.
            </p>
            {typeof state === "object" && <p class="error">{state.error}</p>}
            <div class="buttons">
                <button
                    class="primary"
                    disabled={state === "adding"}
                    onClick={add}
                >
                    {state === "adding" ? "Adding…" : "Add the field"}
                </button>
            </div>
        </div>
    );
}

/** Last sync (shared by all tabs) and a button to sync everything at once. */
function SyncCheck() {
    const [last, setLast] = useState(lastSyncRun);
    const [now, setNow] = useState(Date.now);
    const [checking, setChecking] = useState(false);
    const [running, setRunning] = useState(syncRunning);
    const [reports, setReports] = useState<SyncReport[]>([]);

    useEffect(() => {
        const timer = setInterval(() => {
            setNow(Date.now());
            setLast(lastSyncRun());
            setRunning(syncRunning());
        }, 1000);
        return () => clearInterval(timer);
    }, []);

    const check = async () => {
        setChecking(true);
        setReports([]);
        setReports(await syncDue({ manual: true, quiet: true }));
        setLast(lastSyncRun());
        setNow(Date.now());
        setChecking(false);
    };

    return (
        <div class="sync-check">
            <p>
                Last synced with Anki: {last ? ago(now - last) : "not yet"}.{" "}
                <button
                    disabled={checking || running}
                    onClick={() => void check()}
                >
                    {checking || running ? "Syncing…" : "Sync now"}
                </button>
            </p>
            <p class="hint">
                Items due in Anki are due on Bunpro, items that aren't due in
                Anki aren't, and answers given on another device or browser are
                sent to Anki. Checked every minute while a Bunpro tab is open
                (every item once an hour).
            </p>
            {reports.map((r, i) => (
                <p key={i} class={r.kind === "warn" ? "error" : "hint"}>
                    {r.text}
                </p>
            ))}
        </div>
    );
}

/** The bridge's known limits, in one place (the README has the same list). */
function Caveats() {
    return (
        <details>
            <summary>Things to know</summary>
            <ul class="hint">
                <li>
                    Answers given on another device or browser (Bunpro's mobile
                    apps untested) reach Anki at a sync on bunpro.jp once the
                    item has been left alone for two minutes, dated then (Anki
                    can't backdate an answer). A day late changes almost
                    nothing. A week late stretches a young card's next interval
                    by about a quarter (recall when it comes due about 82%
                    instead of 85%); mature cards barely notice, and the next
                    review corrects it.
                </li>
                <li>
                    Bunpro doesn't say which of those answers were misses: the
                    script works them out from its answer count and accuracy
                    (truncated to a whole percent). That's exact up to 100
                    answers to an item; past that, one answer can now and then
                    be taken as the wrong grade.
                </li>
                <li>
                    A missed answer reaches Anki as Again, then Good for its
                    wrap-up, as in the browser (Bunpro counts the two as one).
                    Several answers to one item between syncs reach Anki as one,
                    since their order isn't known. Not supported yet: a miss
                    elsewhere whose wrap-up you finish here (Anki gets only the
                    Good), and several misses of a wrap-up re-ask here (may
                    reach Anki as several Agains).
                </li>
                <li>
                    Answers in this browser go to Anki at once, each exactly
                    once. Anki has to be running; answers it can't take wait for
                    up to a day.
                </li>
                <li>
                    An item that comes due in Anki is due on Bunpro within a
                    minute, in background tabs too. The hourly full check moves
                    items Bunpro would bring back in the next 70 minutes before
                    Anki wants them; one that shows early anyway is moved back
                    at the next full check. Until a sync runs, other devices
                    show what Bunpro has due. After a sync that made items due
                    or moved them, Bunpro's review button and badge are
                    refreshed.
                </li>
                <li>
                    Bunpro can't set a date, only a stage, so the script picks
                    one whose next review isn't before Anki's day starts, and
                    makes the item due when it does. Until a sync runs, other
                    devices show the item later than Anki's date. Its stage,
                    level and stats don't mean much for bridged items. Stages
                    assume Bunpro's default interval modifier (1.0), and bridged
                    items stop at stage 11, never Master.
                </li>
                <li>
                    Rare cases that can still go wrong: answering in two tabs at
                    the same moment can lose an answer; closing the tab right
                    after Anki takes an answer can send it again at the next
                    sync; a relearning step longer than Anki's learn-ahead (20
                    min) lets a sync move the item mid wrap-up; answers waiting
                    when Bunpro gives an item a new review are dropped.
                </li>
            </ul>
        </details>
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
        if (!signedIn()) {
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
    if (phase.kind === "failed")
        return (
            <Failed
                message={phase.message}
                onCancel={onCancel}
                onRetry={check}
            />
        );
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
