/** The "Bridge to Anki" button on Bunpro item pages. */
import { Link, LinkBroken, LinkOff } from "lucide-preact";
import {
    useCallback,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
} from "preact/hooks";

import {
    ankiDay,
    findStub,
    planStub,
    readLinkedPreset,
    type Stub,
    type StubPlan,
    type StubStatus,
    stubStatus,
} from "@/anki/stubs";
import { type PageChange, watchPageChanges } from "@/bunpro/answers";
import {
    fetchReview,
    fetchItem,
    itemKey,
    type Item,
    type ReviewState,
} from "@/bunpro/items";
import { bridgeItem, unbridge as unbridgeStubs } from "@/bridge/bridgeItems";
import type { ReviewableType } from "@/bunpro/reviews";
import { accountMismatch, intervalModifier } from "@/bunpro/account";
import { MASTER_STAGE } from "@/bunpro/stages";
import { loadLink, onLinkChanged, stageRule } from "@/storage";

import {
    CLOSE_ANKI,
    Failed,
    Panel,
    RowButton,
    type RowProps,
    useMark,
} from "./kit";

type State =
    | { kind: "loading" }
    | { kind: "unlinked" }
    | { kind: "error"; message: string; open: boolean }
    | { kind: "not-in-reviews"; item: Item }
    | { kind: "fsrs"; item: Item; review: ReviewState }
    | {
          kind: "bridged";
          item: Item;
          stub: Stub;
          review: ReviewState | null;
          status: StubStatus | null;
          view: "button" | "stats" | "unbridge";
      }
    | {
          kind: "ready";
          item: Item;
          review: ReviewState;
          plan: StubPlan;
          deckName: string;
          confirming: boolean;
          /** Set if the item changed on Bunpro after the panel first read it: the stage it had. */
          changed: { streak: number } | null;
      }
    | { kind: "creating"; item: Item }
    | { kind: "unbridging" };

const differs = (a: ReviewState, b: ReviewState) =>
    a.streak !== b.streak || a.nextReview !== b.nextReview || a.fsrs !== b.fsrs;

/** Whether a change on the page concerns the item shown (not while creating, or on an error). */
function follows(state: State, change: PageChange): boolean {
    if (
        state.kind !== "ready" &&
        state.kind !== "bridged" &&
        state.kind !== "not-in-reviews" &&
        state.kind !== "fsrs"
    )
        return false;
    const reviewIds =
        state.kind === "ready" || state.kind === "fsrs"
            ? [state.review.id]
            : state.kind === "bridged"
              ? [
                    state.stub.reviewId,
                    ...(state.review ? [state.review.id] : []),
                ]
              : [];
    return (
        change.items.some((i) => itemKey(i) === itemKey(state.item)) ||
        reviewIds.some((id) => change.reviewIds.includes(id))
    );
}

/**
 * What a reload caused by a change on the page shows: the view the user is in
 * stays, with the fresh data, unless the kind of state changed. Nothing
 * replaces a stub being created or deleted.
 */
function keepView(current: State, fresh: State): State {
    // Those paths reload by themselves when they finish.
    if (current.kind === "creating" || current.kind === "unbridging")
        return current;
    if (current.kind === "ready" && fresh.kind === "ready")
        return differs(current.review, fresh.review)
            ? {
                  ...fresh,
                  confirming: current.confirming,
                  changed: { streak: current.review.streak },
              }
            : current;
    if (
        current.kind === "bridged" &&
        fresh.kind === "bridged" &&
        current.stub.reviewId === fresh.stub.reviewId
    )
        return { ...fresh, view: current.view };
    return fresh;
}

/** The same state with its panel put away. */
function closePanel(state: State): State {
    if (state.kind === "bridged" && state.view !== "button")
        return { ...state, view: "button" };
    if (state.kind === "ready" && state.confirming)
        return { ...state, confirming: false };
    if (state.kind === "error" && state.open) return { ...state, open: false };
    return state;
}

export function Bridge({
    type,
    slug,
    rowOpen = true,
    onMark,
}: {
    type: ReviewableType;
    slug: string;
} & RowProps) {
    const [state, setState] = useState<State>({ kind: "loading" });
    useMark(
        state.kind === "bridged" || state.kind === "error" ? state.kind : null,
        onMark,
    );
    // A ref: requests that end later open their panel only on a row still out.
    const rowOpenRef = useRef(rowOpen);
    useLayoutEffect(() => {
        rowOpenRef.current = rowOpen;
        if (!rowOpen) setState(closePanel);
    }, [rowOpen]);
    const fail = useCallback(
        (message: string) =>
            setState({ kind: "error", message, open: rowOpenRef.current }),
        [],
    );

    const read = useCallback(
        (was: ReviewState | null, keep = false) => {
            const link = loadLink();
            if (!link) {
                setState({ kind: "unlinked" });
                return;
            }
            // A reload for a change on the page leaves the view in place.
            const show = (fresh: State) =>
                setState((current) =>
                    keep ? keepView(current, fresh) : fresh,
                );
            if (!keep) setState({ kind: "loading" });
            (async () => {
                // Independent requests in parallel: each AnkiConnect request costs
                // 150–250 ms through Tampermonkey.
                const mismatch = await accountMismatch(link);
                if (mismatch) {
                    fail(mismatch);
                    return;
                }
                const presetP = readLinkedPreset(link);
                // Looked up while Bunpro is asked; awaited (and its error shown) below.
                const todayP = ankiDay();
                todayP.catch(() => undefined);
                const item = await fetchItem(type, slug);
                const [stub, review, { deckName, config }] = await Promise.all([
                    findStub(link, item),
                    fetchReview(item),
                    presetP,
                ]);
                if (stub) {
                    const status = await stubStatus(stub, config);
                    show({
                        kind: "bridged",
                        item,
                        stub,
                        review,
                        status,
                        view: "button",
                    });
                    return;
                }
                if (!review) {
                    show({ kind: "not-in-reviews", item });
                    return;
                }
                if (review.fsrs) {
                    show({ kind: "fsrs", item, review });
                    return;
                }
                const plan = planStub(
                    review,
                    config,
                    await todayP,
                    await intervalModifier(item.type),
                    stageRule.load(),
                );
                show({
                    kind: "ready",
                    item,
                    review,
                    plan,
                    deckName,
                    confirming: was !== null && rowOpenRef.current,
                    changed: was && { streak: was.streak },
                });
            })().catch((error: unknown) => fail(String(error)));
        },
        [type, slug, fail],
    );
    const load = useCallback(() => read(null), [read]);
    useEffect(load, [load]);
    // The page's own changes and reads of the item: a stage set on the page
    // isn't followed by anything else that would refresh this.
    // Reads the latest state, so an event right after a render isn't judged by the one before.
    const shownRef = useRef(state);
    useLayoutEffect(() => {
        shownRef.current = state;
    }, [state]);
    useEffect(
        () =>
            watchPageChanges((change) => {
                if (follows(shownRef.current, change)) read(null, true);
            }),
        [read],
    );
    // Setting up (or linking another deck) in Settings changes what this shows.
    useEffect(() => onLinkChanged(load), [load]);

    const create = (s: Extract<State, { kind: "ready" }>) => {
        const link = loadLink();
        if (!link) {
            setState({ kind: "unlinked" });
            return;
        }
        setState({ kind: "creating", item: s.item });
        // The plan may be from before a stage was set on the page or elsewhere.
        fetchReview(s.item)
            .then((fresh) => {
                if (!fresh || differs(fresh, s.review)) {
                    read(fresh && s.review);
                    return undefined;
                }
                return bridgeItem(link, s).then(() => load());
            })
            .catch((error: unknown) => fail(String(error)));
    };

    const unbridge = (item: Item, stub: Stub) => {
        setState({ kind: "unbridging" });
        unbridgeStubs(item.title, [stub]).then(
            () => load(),
            (error: unknown) => fail(String(error)),
        );
    };

    const close = () => setState(closePanel);
    switch (state.kind) {
        case "loading":
            return <RowButton icon={Link} label="Bunpro FSRS…" disabled />;
        case "unlinked":
            // The row's Settings button and the indicator say so.
            return null;
        case "error":
            return (
                <>
                    <RowButton
                        icon={LinkBroken}
                        label="Bridge error"
                        title={state.message}
                        onClick={() =>
                            setState({ ...state, open: !state.open })
                        }
                    />
                    {state.open && (
                        <Panel onClose={close}>
                            <Failed message={state.message} onRetry={load} />
                        </Panel>
                    )}
                </>
            );
        case "not-in-reviews":
            return (
                <RowButton
                    icon={LinkBroken}
                    label="Not in your reviews"
                    title="Not in your reviews: add it on Bunpro first"
                    disabled
                />
            );
        case "fsrs":
            return (
                <RowButton
                    icon={LinkBroken}
                    label="Scheduled by Bunpro's FSRS"
                    title="Bunpro schedules this item with its own FSRS, so it can't be bridged"
                    disabled
                />
            );
        case "bridged": {
            const show = (view: typeof state.view) =>
                setState({ ...state, view });
            return (
                <>
                    <RowButton
                        icon={LinkOff}
                        label="In Anki ✓"
                        onClick={() =>
                            show(state.view === "button" ? "stats" : "button")
                        }
                    />
                    {state.view === "stats" && (
                        <Stats
                            state={state}
                            onClose={close}
                            onUnbridge={() => show("unbridge")}
                        />
                    )}
                    {state.view === "unbridge" && (
                        <ConfirmUnbridge
                            state={state}
                            onCancel={close}
                            onUnbridge={() => unbridge(state.item, state.stub)}
                        />
                    )}
                </>
            );
        }
        case "creating":
            return <RowButton icon={Link} label="Creating stub…" disabled />;
        case "unbridging":
            return <RowButton icon={LinkOff} label="Deleting stub…" disabled />;
        case "ready":
            return (
                <>
                    <RowButton
                        icon={Link}
                        label="Bridge to Anki"
                        class="primary"
                        onClick={() =>
                            setState({
                                ...state,
                                confirming: !state.confirming,
                            })
                        }
                    />
                    {state.confirming && (
                        <Confirm
                            state={state}
                            onCancel={close}
                            onCreate={() => create(state)}
                        />
                    )}
                </>
            );
    }
}

const formatDate = (iso: string | null) =>
    iso
        ? new Date(iso).toLocaleString(undefined, {
              dateStyle: "medium",
              timeStyle: "short",
          })
        : "—";

const days = (n: number) =>
    n === 0 ? "today" : n > 0 ? `in ${n} d` : `${-n} d overdue`;

function BunproRow({ review }: { review: ReviewState | null }) {
    return (
        <tr>
            <th>Bunpro</th>
            <td>
                {review ? (
                    <>
                        stage {review.streak}, next review{" "}
                        {formatDate(review.nextReview)}
                        <br />
                        {review.timesStudied} reviews, {review.accuracy}%
                        correct
                        {review.recurringMastered && (
                            <>
                                <br />
                                Master+ brings it back about 8 months after it
                                reaches Master
                            </>
                        )}
                    </>
                ) : (
                    "not in your reviews"
                )}
            </td>
        </tr>
    );
}

function Stats({
    state,
    onClose,
    onUnbridge,
}: {
    state: Extract<State, { kind: "bridged" }>;
    onClose: () => void;
    onUnbridge: () => void;
}) {
    const { item, stub, review, status } = state;
    const mismatch = review !== null && review.id !== stub.reviewId;
    return (
        <Panel
            title={`${item.title} in Anki`}
            onClose={onClose}
            buttons={<button onClick={onUnbridge}>Unbridge…</button>}
        >
            <table>
                <tbody>
                    <BunproRow review={review} />
                    {status && (
                        <tr>
                            <th>Anki stub</th>
                            <td>
                                {status.type}, interval {status.ivl} d
                                {status.dueInDays !== null &&
                                    `, due ${days(status.dueInDays)}`}
                                <br />
                                {status.memory
                                    ? `stability ${status.memory.stability.toFixed(0)} d, difficulty ${status.memory.difficulty.toFixed(1)}`
                                    : `ease ${(status.factor / 1000).toFixed(2)}`}
                                {status.retrievability !== null &&
                                    `, recall ${Math.round(status.retrievability * 100)}%`}
                                <br />
                                {status.reps} reps, {status.lapses} lapses
                            </td>
                        </tr>
                    )}
                </tbody>
            </table>
            {status?.memory?.estimated && (
                <p class="hint">
                    No FSRS answer yet: stability and difficulty are estimates.
                </p>
            )}
            {mismatch && (
                <p class="error">
                    This item has a new Bunpro review. The next sync updates the
                    stub.
                </p>
            )}
            {review?.fsrs && (
                <p class="error">
                    Bunpro schedules this item with its own FSRS now, so the
                    script no longer moves it. Unbridge it.
                </p>
            )}
        </Panel>
    );
}

function ConfirmUnbridge({
    state,
    onCancel,
    onUnbridge,
}: {
    state: Extract<State, { kind: "bridged" }>;
    onCancel: () => void;
    onUnbridge: () => void;
}) {
    const { item, review } = state;
    return (
        <Panel
            title={`Unbridge ${item.title}`}
            buttons={
                <>
                    <button onClick={onCancel}>Cancel</button>
                    <button class="danger" onClick={onUnbridge}>
                        Delete stub
                    </button>
                </>
            }
        >
            <table>
                <tbody>
                    <BunproRow review={review} />
                </tbody>
            </table>
            <p>
                Deletes the stub and its review history. Bunpro schedules the
                item itself again.
            </p>
            {review?.streak === MASTER_STAGE && !review.recurringMastered && (
                <p class="hint">
                    It's mastered, so it won't come back unless you reset it.
                </p>
            )}
            <p class="hint">{CLOSE_ANKI}</p>
        </Panel>
    );
}

function Confirm({
    state,
    onCancel,
    onCreate,
}: {
    state: Extract<State, { kind: "ready" }>;
    onCancel: () => void;
    onCreate: () => void;
}) {
    const { item, review, plan, deckName } = state;
    return (
        <Panel
            title={`Bridge ${item.title} to Anki`}
            buttons={
                <>
                    <button onClick={onCancel}>Cancel</button>
                    <button class="primary" onClick={onCreate}>
                        Create stub
                    </button>
                </>
            }
        >
            {state.changed && (
                <p class="note">
                    Changed on Bunpro since you opened this:{" "}
                    {state.changed.streak === review.streak
                        ? "its next review moved"
                        : `stage ${state.changed.streak} → ${review.streak}`}
                    . Check the new plan below.
                </p>
            )}
            <table>
                <tbody>
                    <BunproRow review={review} />
                    <tr>
                        <th>Anki stub</th>
                        <td>
                            interval {plan.ivl} d, due{" "}
                            {plan.dueRange
                                ? `in about ${plan.dueInDays} d`
                                : days(plan.dueInDays)}
                            <br />
                            {plan.difficulty === null
                                ? `ease ${plan.factor / 1000} (preset has no FSRS-6 parameters)`
                                : `difficulty ${plan.difficulty.toFixed(1)} (ease ${(plan.factor / 1000).toFixed(2)})`}
                            , {plan.reps} reps, {plan.lapses} lapses
                        </td>
                    </tr>
                </tbody>
            </table>
            {plan.neverAnswered && (
                <p class="hint">
                    Never answered on Bunpro: difficulty assumes one Good.
                </p>
            )}
            {plan.mastered && (
                <p class="hint">
                    Mastered on Bunpro: it comes back in{" "}
                    {plan.dueRange && "about "}
                    {plan.ivl} days.
                </p>
            )}
            <p class="hint">
                Deck: {deckName}. {CLOSE_ANKI}
            </p>
        </Panel>
    );
}
