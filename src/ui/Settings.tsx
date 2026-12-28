import type { ComponentChildren } from "preact";
import {
    useEffect,
    useId,
    useLayoutEffect,
    useRef,
    useState,
} from "preact/hooks";

import {
    type AnkiState,
    type CreateOptions,
    type Preset,
    createNew,
    preflight,
    validate,
} from "@/anki/setup";
import { lastSyncRun, syncDue, syncRunning } from "@/bridge/syncDue";
import {
    EXPERIMENTS,
    linkedEntry,
    summarize,
    type SyncReport,
    unlinkedEntry,
} from "@/bridge/entries";
import { signedIn } from "@/bunpro/api";
import { masterPlusWarning } from "@/bunpro/settings";
import type { StageRule } from "@/bunpro/stages";
import {
    type AnkiLink,
    type AutoBridge,
    clearLink,
    type Experiments,
    indicatorPosition,
    loadAnswers,
    loadAutoBridge,
    loadExperiments,
    loadLink,
    MAX_SESSION_HOLD_SECONDS,
    onIndicatorMoved,
    saveAutoBridge,
    saveExperiments,
    saveLink,
    sessionHoldSeconds,
    stageRule,
} from "@/storage";
import { plural } from "@/util";

import { RefreshCw } from "./icons";
import {
    Buttons,
    CLOSE_ANKI,
    CloseButton,
    Failed,
    Problems,
    useUnread,
} from "./kit";
import { LinkExisting } from "./LinkExisting";
import { Notifications } from "./Notifications";
import { notify } from "./notice";

const DEFAULTS = {
    deckName: "Bunpro",
    noteTypeName: "Bunpro stub",
    desiredRetention: 0.9,
};

/** Rounded to the field's step: Anki may store e.g. 0.8500000238. */
const retentionOf = (preset: Preset) =>
    Math.round(preset.desiredRetention * 100) / 100;

export type SettingsTab = "general" | "experiments" | "notifications";

/** The tabs while no deck is linked, or one is being set up again. */
type SetupTab = "create" | "link" | "log";

export function Settings({
    onClose,
    tab = "general",
}: {
    onClose: () => void;
    tab?: SettingsTab;
}) {
    const [link, setLink] = useState<AnkiLink | null>(loadLink);
    // The tab setting up starts on; null while not setting up.
    const [settingUp, setSettingUp] = useState<SetupTab | null>(() => {
        if (link) return null;
        return tab === "notifications" ? "log" : "create";
    });
    const [unlinking, setUnlinking] = useState(false);

    return (
        <>
            <h2>Bunpro FSRS</h2>
            {settingUp ? (
                <Setup
                    initial={settingUp}
                    onDone={(created) => {
                        const replaced = loadLink()?.deckId ?? null;
                        saveLink(created);
                        notify("ok", linkedEntry(created.deckId, replaced));
                        setLink(created);
                        setSettingUp(null);
                    }}
                    // With no link there is no step to go back from: × closes.
                    onCancel={link ? () => setSettingUp(null) : undefined}
                />
            ) : link && unlinking ? (
                <Unlink
                    link={link}
                    onDone={() => {
                        setUnlinking(false);
                        setLink(null);
                        setSettingUp("create");
                    }}
                    onCancel={() => setUnlinking(false)}
                />
            ) : (
                link && (
                    <Tabs
                        link={link}
                        initial={tab}
                        onUnlink={() => setUnlinking(true)}
                        onSetUp={() => setSettingUp("create")}
                    />
                )
            )}
            {/* Last, so opening the dialog doesn't focus it. */}
            <CloseButton onClick={onClose} />
        </>
    );
}

const TABS: readonly (readonly [SettingsTab, string])[] = [
    ["general", "General"],
    ["experiments", "Experiments"],
    ["notifications", "Log"],
];

/** The Log tab's name, and the unread warnings and errors. */
function LogLabel() {
    const unread = useUnread();
    const count = unread.errors + unread.warnings;
    return (
        <>
            Log
            {count > 0 && <span class="count">{count}</span>}
        </>
    );
}

/** What Settings shows for a linked deck. */
function Tabs({
    link,
    initial,
    onUnlink,
    onSetUp,
}: {
    link: AnkiLink;
    initial: SettingsTab;
    onUnlink: () => void;
    onSetUp: () => void;
}) {
    const [tab, setTab] = useState(initial);
    const bodyRef = useRef<HTMLDivElement>(null);
    // The tabs share one scrolling box: each starts at its top.
    useLayoutEffect(() => bodyRef.current?.scrollTo(0, 0), [tab]);
    return (
        <>
            <div class="tabs" role="tablist">
                {TABS.map(([name, label]) => (
                    <button
                        key={name}
                        role="tab"
                        aria-selected={tab === name}
                        onClick={() => setTab(name)}
                    >
                        {name === "notifications" ? <LogLabel /> : label}
                    </button>
                ))}
            </div>
            {/* Scrolls, so the dialog keeps one height. */}
            <div class="tab-body" ref={bodyRef}>
                {/* Only hidden, so Sync now's reports survive a look at another tab. */}
                <div class="general" hidden={tab !== "general"}>
                    <SyncCheck />
                    <AutoBridgeSettings />
                    <StageRuleSettings />
                    <SessionHoldSettings />
                    <StatusIconSettings />
                    <DeckSettings
                        link={link}
                        onSetUp={onSetUp}
                        onUnlink={onUnlink}
                    />
                </div>
                {tab === "experiments" && <ExperimentSettings />}
                {tab === "notifications" && <Notifications />}
            </div>
        </>
    );
}

/** Forget the linked deck. Its stubs stay in Anki, with their review history. */
function Unlink({
    link,
    onDone,
    onCancel,
}: {
    link: AnkiLink;
    onDone: () => void;
    onCancel: () => void;
}) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const unlink = async () => {
        setBusy(true);
        setError(null);
        // Gone already after a failed try, or unlinked in another tab: that
        // has been logged.
        const linked = loadLink();
        // Only for the Log: if they can't be read, clearing fails too.
        const waiting = await loadAnswers().then(
            (answers) => answers.length,
            () => 0,
        );
        let dropped = 0;
        try {
            await clearLink();
            dropped = waiting;
            onDone();
        } catch (e) {
            setError(String(e));
            setBusy(false);
        } finally {
            if (linked) notify("ok", unlinkedEntry(linked.deckId, dropped));
        }
    };

    return (
        <>
            <p>
                Unlink deck <code>did:{link.deckId}</code>? Answers stop going
                to Anki, and Bunpro schedules your items itself again.
            </p>
            <p class="hint">
                The stubs stay in Anki, so you can link the deck again later
                (Link existing). To remove them for good, search{" "}
                <code>mid:{link.noteTypeId}</code> in Anki's Browser and delete
                the notes. That deletes their review history too.
            </p>
            {error && <p class="error">{error}</p>}
            <Buttons>
                <button disabled={busy} onClick={onCancel}>
                    Cancel
                </button>
                <button
                    class="primary"
                    disabled={busy}
                    onClick={() => void unlink()}
                >
                    Unlink
                </button>
            </Buttons>
        </>
    );
}

interface SetupProps {
    onDone: (link: AnkiLink) => void;
    onCancel?: (() => void) | undefined;
}

function Setup({ initial, ...props }: SetupProps & { initial: SetupTab }) {
    const [path, setPath] = useState<SetupTab>(initial);
    const { onCancel } = props;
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
                <button
                    role="tab"
                    aria-selected={path === "log"}
                    onClick={() => setPath("log")}
                >
                    <LogLabel />
                </button>
            </div>
            {/* One height for all, at every step. Keyed, so each starts at its top. */}
            {path === "log" ? (
                <>
                    <div class="tab-body" key={path}>
                        <Notifications />
                    </div>
                    {/* The steps' Cancel isn't here. */}
                    {onCancel && (
                        <Buttons>
                            <button onClick={onCancel}>Cancel</button>
                        </Buttons>
                    )}
                </>
            ) : (
                <div class="tab-body setup" key={path}>
                    {path === "create" ? (
                        <CreateNew {...props} />
                    ) : (
                        <LinkExisting {...props} />
                    )}
                </div>
            )}
        </>
    );
}

/** A part of a tab under its own heading, which names it for screen readers. */
function Group({
    title,
    description,
    role = "group",
    children,
}: {
    title: string;
    description?: string;
    role?: "group" | "radiogroup";
    children: ComponentChildren;
}) {
    const id = useId();
    const descriptionId = `${id}-description`;
    return (
        <div
            class="group"
            role={role}
            aria-labelledby={id}
            aria-describedby={description && descriptionId}
        >
            <h3 id={id}>{title}</h3>
            {description && (
                <p class="desc" id={descriptionId}>
                    {description}
                </p>
            )}
            {children}
        </div>
    );
}

/** A checkbox or radio button, its label, and what the choice means. */
function Choice({
    type,
    label,
    description,
    name,
    checked,
    onChange,
}: {
    type: "checkbox" | "radio";
    label: string;
    description?: string;
    name?: string;
    checked: boolean;
    onChange: () => void;
}) {
    const id = useId();
    const descriptionId = `${id}-description`;
    return (
        <div class="field">
            <input
                id={id}
                type={type}
                name={name}
                checked={checked}
                onChange={onChange}
                aria-describedby={description && descriptionId}
            />
            <label for={id}>{label}</label>
            {description && (
                <p class="desc" id={descriptionId}>
                    {description}
                </p>
            )}
        </div>
    );
}

/** The linked deck, and what changes the link. */
function DeckSettings({
    link,
    onSetUp,
    onUnlink,
}: {
    link: AnkiLink;
    onSetUp: () => void;
    onUnlink: () => void;
}) {
    // IDs, not names: they're what the link holds, they stay right after a
    // rename, and Anki's Browser search takes them as they are.
    return (
        <Group title="Anki deck">
            <dl class="deck">
                {link.bunproUsername && (
                    <>
                        <dt>Bunpro account</dt>
                        <dd>{link.bunproUsername}</dd>
                    </>
                )}
                <dt>Deck</dt>
                <dd>
                    <code>did:{link.deckId}</code>
                </dd>
                <dt>Note type</dt>
                <dd>
                    <code>mid:{link.noteTypeId}</code>
                </dd>
            </dl>
            <p class="desc">
                Don't study this deck in Anki: its answers come from Bunpro.
            </p>
            <Buttons>
                <button onClick={onSetUp}>Set up again</button>
                <button onClick={onUnlink}>Unlink…</button>
            </Buttons>
        </Group>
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
        <Group
            title="Bridge new lessons automatically"
            description="For lessons from now on. Bridge earlier items from their page or deck."
        >
            <div class="fields">
                {(
                    [
                        ["GrammarPoint", "Grammar"],
                        ["Vocab", "Vocab"],
                    ] as const
                ).map(([type, label]) => (
                    <Choice
                        key={type}
                        type="checkbox"
                        label={label}
                        checked={value[type]}
                        onChange={() => toggle(type)}
                    />
                ))}
            </div>
        </Group>
    );
}

const STAGE_RULES: readonly (readonly [StageRule, string, string])[] = [
    [
        "later",
        "Later",
        "The next longer stage. If the script stops, items come back around Anki's date or later.",
    ],
    [
        "earlier",
        "Earlier",
        "The next shorter stage. If the script stops, items come back around Anki's date or earlier. Moves more items on Bunpro.",
    ],
];

/** Radio buttons for which side of Anki's interval the parking stage errs on. */
function StageRuleSettings() {
    const [value, setValue] = useState<StageRule>(stageRule.load);
    const choose = (rule: StageRule) => {
        stageRule.save(rule);
        setValue(rule);
    };
    return (
        <Group
            title="Bunpro stage"
            description="For items whose Anki interval is between two stages. Applies within the hour."
            role="radiogroup"
        >
            {STAGE_RULES.map(([rule, label, description]) => (
                <Choice
                    key={rule}
                    type="radio"
                    name="stage-rule"
                    label={label}
                    description={description}
                    checked={value === rule}
                    onChange={() => choose(rule)}
                />
            ))}
        </Group>
    );
}

/** How long a review session's start waits for the script, at most. */
function SessionHoldSettings() {
    // On commit, not on each keystroke: a half-typed number isn't the choice.
    const commit = (input: HTMLInputElement) => {
        const typed = input.valueAsNumber;
        if (Number.isFinite(typed))
            sessionHoldSeconds.save(
                Math.min(
                    MAX_SESSION_HOLD_SECONDS,
                    Math.max(0, Math.round(typed)),
                ),
            );
        // What was saved, also when the field can't be read.
        input.value = String(sessionHoldSeconds.load());
    };
    const id = useId();
    const descriptionId = `${id}-description`;
    return (
        <div class="group row long">
            <label for={id}>Pre-session sync timeout</label>
            <div class="control">
                <input
                    id={id}
                    type="number"
                    min="0"
                    max={MAX_SESSION_HOLD_SECONDS}
                    step="1"
                    defaultValue={String(sessionHoldSeconds.load())}
                    onChange={(e) => commit(e.currentTarget)}
                    aria-describedby={descriptionId}
                />
            </div>
            <p class="desc" id={descriptionId}>
                Maximum seconds to sync due items before a review session. Each
                mismatch takes 1–2. Applies on the next page load.
            </p>
        </div>
    );
}

/** Puts a dragged status icon back in its corner. */
function StatusIconSettings() {
    const [position, setPosition] = useState(indicatorPosition.load);
    useEffect(
        () => onIndicatorMoved(() => setPosition(indicatorPosition.load())),
        [],
    );
    const descriptionId = useId();
    return (
        <div class="group row">
            <h3>Status icon</h3>
            <div class="control">
                <button
                    disabled={!position}
                    onClick={() => indicatorPosition.save(null)}
                    aria-describedby={descriptionId}
                >
                    Reset position
                </button>
            </div>
            <p class="desc" id={descriptionId}>
                You can drag it anywhere on the page.
            </p>
        </div>
    );
}

/** Switches for each way of recovering answers given elsewhere. */
function ExperimentSettings() {
    const [value, setValue] = useState<Experiments>(loadExperiments);
    const toggle = (key: keyof Experiments) => {
        const next = { ...value, [key]: !value[key] };
        saveExperiments(next);
        setValue(next);
    };
    return (
        <Group
            title="Recover answers given elsewhere"
            description="On another device or in the app. With one off, those answers don't reach Anki, and Anki keeps its schedule."
        >
            {EXPERIMENTS.map(([key, label, description]) => (
                <Choice
                    key={key}
                    type="checkbox"
                    label={label}
                    description={description}
                    checked={value[key]}
                    onChange={() => toggle(key)}
                />
            ))}
        </Group>
    );
}

function ago(ms: number): string {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return `${plural(s, "second")} ago`;
    const m = Math.round(s / 60);
    if (m < 60) return `${plural(m, "minute")} ago`;
    const h = Math.round(m / 60);
    return h < 24
        ? `${plural(h, "hour")} ago`
        : `${plural(Math.round(h / 24), "day")} ago`;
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
        const found = await syncDue({ manual: true });
        // Recovered answers are told as they're sent, in the Log only.
        setReports(
            found.length > 0
                ? summarize(found)
                : [
                      {
                          kind: "ok",
                          text: "Found answers given elsewhere: see the Log.",
                      },
                  ],
        );
        setLast(lastSyncRun());
        setNow(Date.now());
        setChecking(false);
    };

    const busy = checking || running;
    return (
        <div class="group">
            <div class="sync">
                <button
                    class={busy ? "icon running" : "icon"}
                    aria-label="Sync now"
                    title="Sync now"
                    disabled={busy}
                    onClick={() => void check()}
                >
                    <RefreshCw size={18} />
                </button>
                <div>
                    <p>
                        {busy ? (
                            "Syncing…"
                        ) : last ? (
                            <>
                                Last synced <time>{ago(now - last)}</time>
                            </>
                        ) : (
                            "Not synced yet"
                        )}
                    </p>
                    <p class="hint">
                        Runs every minute while a Bunpro tab is open.{" "}
                        <a
                            href="https://github.com/juchym/bunpro-fsrs#things-to-know"
                            target="_blank"
                            rel="noreferrer"
                        >
                            How it works
                        </a>
                    </p>
                </div>
            </div>
            {reports.map((r, i) => (
                <p key={i} class={r.kind === "ok" ? "hint" : "error"}>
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
        masterPlusWarning(stageRule.load()).then(setMasterPlus, () =>
            setMasterPlus(null),
        );
        if (!signedIn()) {
            setPhase({ kind: "failed", message: "Sign in to Bunpro first." });
            return;
        }
        preflight().then(
            (state) => {
                // Default preset (ID 1) if it's in use, else the first one.
                const clone =
                    state.presets.find((p) => p.id === 1) ??
                    state.presets.at(0);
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
                        <Buttons>
                            {onCancel && (
                                <button onClick={onCancel}>Cancel</button>
                            )}
                            <button class="primary" onClick={check}>
                                Start over
                            </button>
                        </Buttons>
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
            <p class="note">{CLOSE_ANKI}</p>
            <p>Creates a deck, a preset and a note type for the stubs.</p>

            <label for="deck">Deck name</label>
            <input
                id="deck"
                value={options.deckName}
                onInput={(e) => set("deckName", e.currentTarget.value)}
            />
            <p class="hint">
                A new or empty deck; subdecks like <code>Japanese::Bunpro</code>{" "}
                work. The preset gets the same name.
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
                Copies its FSRS parameters. Steps and daily limits are set for
                stubs; the rest is yours to change in Anki.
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

            <Problems items={problems} />

            <Buttons>
                {onCancel && (
                    <button type="button" onClick={onCancel}>
                        Cancel
                    </button>
                )}
                <button type="submit" class="primary">
                    Create
                </button>
            </Buttons>
        </form>
    );
}
