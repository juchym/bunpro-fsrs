/** The "Bridge to Anki" button on Bunpro item pages. */
import {
    useCallback,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
} from "preact/hooks";

import {
    ankiDay,
    createStub,
    deleteStubs,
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
import type { ReviewableType } from "@/bunpro/reviews";
import { accountMismatch, intervalModifier } from "@/bunpro/account";
import { MASTER_STAGE } from "@/bunpro/stages";
import { loadLink, onLinkChanged, stageRule } from "@/storage";

import { openSettings } from "./dialog";
import { CLOSE_ANKI, Failed, Panel } from "./kit";

type State =
    | { kind: "loading" }
    | { kind: "unlinked" }
    | { kind: "error"; message: string }
    | { kind: "not-in-reviews"; item: Item }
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
    a.streak !== b.streak || a.nextReview !== b.nextReview;

/** Whether a change on the page concerns the item shown (not while creating, or on an error). */
function follows(state: State, change: PageChange): boolean {
    if (
        state.kind !== "ready" &&
        state.kind !== "bridged" &&
        state.kind !== "not-in-reviews"
    )
        return false;
    const reviewIds =
        state.kind === "ready"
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

export function Bridge({ type, slug }: { type: ReviewableType; slug: string }) {
    const [state, setState] = useState<State>({ kind: "loading" });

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
                    setState({ kind: "error", message: mismatch });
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
                    confirming: was !== null,
                    changed: was && { streak: was.streak },
                });
            })().catch((error: unknown) =>
                setState({ kind: "error", message: String(error) }),
            );
        },
        [type, slug],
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
                return createStub(link, s).then(() => load());
            })
            .catch((error: unknown) =>
                setState({ kind: "error", message: String(error) }),
            );
    };

    const unbridge = (stub: Stub) => {
        setState({ kind: "unbridging" });
        deleteStubs([stub]).then(
            () => load(),
            (error: unknown) =>
                setState({ kind: "error", message: String(error) }),
        );
    };

    switch (state.kind) {
        case "loading":
            return <button disabled>Bunpro FSRS…</button>;
        case "unlinked":
            return <button onClick={openSettings}>Set up Bunpro FSRS</button>;
        case "error":
            return (
                <Panel>
                    <Failed message={state.message} onRetry={load} />
                </Panel>
            );
        case "not-in-reviews":
            return (
                <button disabled title="Add it to your Bunpro reviews first">
                    Not in your reviews
                </button>
            );
        case "bridged": {
            const show = (view: typeof state.view) =>
                setState({ ...state, view });
            if (state.view === "button")
                return <button onClick={() => show("stats")}>In Anki ✓</button>;
            if (state.view === "stats")
                return (
                    <Stats
                        state={state}
                        onClose={() => show("button")}
                        onUnbridge={() => show("unbridge")}
                    />
                );
            return (
                <ConfirmUnbridge
                    state={state}
                    onCancel={() => show("button")}
                    onUnbridge={() => unbridge(state.stub)}
                />
            );
        }
        case "creating":
            return <button disabled>Creating stub…</button>;
        case "unbridging":
            return <button disabled>Deleting stub…</button>;
        case "ready":
            return state.confirming ? (
                <Confirm
                    state={state}
                    onCancel={() => setState({ ...state, confirming: false })}
                    onCreate={() => create(state)}
                />
            ) : (
                <button
                    class="primary"
                    onClick={() => setState({ ...state, confirming: true })}
                >
                    Bridge to Anki
                </button>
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
                                Master+ may bring it back early once at Master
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
            buttons={
                <>
                    <button onClick={onUnbridge}>Unbridge…</button>
                    <button onClick={onClose}>Close</button>
                </>
            }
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
                            interval {plan.ivl} d, due {days(plan.dueInDays)}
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
                    Mastered on Bunpro: it comes back in {plan.ivl} days.
                </p>
            )}
            <p class="hint">
                Deck: {deckName}. {CLOSE_ANKI}
            </p>
        </Panel>
    );
}
