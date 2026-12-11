/** The "Bridge to Anki" button on Bunpro item pages. */
import { useCallback, useEffect, useState } from "preact/hooks";

import {
    ankiDayNumber,
    ankiToday,
    createStub,
    deleteStubs,
    findStub,
    planStub,
    readLinkedPreset,
    type StubInfo,
    type StubPlan,
    type StubStatus,
    stubStatus,
} from "@/anki/stubs";
import {
    fetchReview,
    fetchItem,
    type Item,
    type ReviewState,
} from "@/bunpro/items";
import type { ReviewableType } from "@/bunpro/reviews";
import { MASTER_STAGE } from "@/bunpro/stages";
import { loadLink, onLinkChanged } from "@/storage";

import { openSettings } from "./dialog";

type State =
    | { kind: "loading" }
    | { kind: "unlinked" }
    | { kind: "error"; message: string }
    | { kind: "not-in-reviews"; item: Item }
    | {
          kind: "bridged";
          item: Item;
          stub: StubInfo;
          review: ReviewState | null;
          status: StubStatus | null;
          open: boolean;
      }
    | {
          kind: "ready";
          item: Item;
          review: ReviewState;
          plan: StubPlan;
          deckName: string;
      }
    | { kind: "creating"; item: Item }
    | {
          kind: "unbridge";
          item: Item;
          stub: StubInfo;
          review: ReviewState | null;
      }
    | { kind: "unbridging" }
    | {
          kind: "confirm";
          item: Item;
          review: ReviewState;
          plan: StubPlan;
          deckName: string;
      };

export function Bridge({ type, slug }: { type: ReviewableType; slug: string }) {
    const [state, setState] = useState<State>({ kind: "loading" });

    const load = useCallback(() => {
        const link = loadLink();
        if (!link) return setState({ kind: "unlinked" });
        setState({ kind: "loading" });
        (async () => {
            // Independent requests in parallel: each AnkiConnect request costs
            // 150–250 ms through Tampermonkey.
            const presetP = readLinkedPreset(link);
            void ankiDayNumber().catch(() => null); // cached for stubStatus
            const item = await fetchItem(type, slug);
            const [stub, review, { deckName, config }] = await Promise.all([
                findStub(link, item),
                fetchReview(item),
                presetP,
            ]);
            if (stub) {
                const status = await stubStatus(stub, config);
                return setState({
                    kind: "bridged",
                    item,
                    stub,
                    review,
                    status,
                    open: false,
                });
            }
            if (!review) return setState({ kind: "not-in-reviews", item });
            const plan = planStub(review, config, await ankiToday());
            setState({ kind: "ready", item, review, plan, deckName });
        })().catch((error: unknown) =>
            setState({ kind: "error", message: String(error) }),
        );
    }, [type, slug]);
    useEffect(load, [load]);
    // Setting up (or linking another deck) in Settings changes what this shows.
    useEffect(() => onLinkChanged(load), [load]);

    const create = (s: Extract<State, { kind: "confirm" }>) => {
        const link = loadLink();
        if (!link) return setState({ kind: "unlinked" });
        setState({ kind: "creating", item: s.item });
        createStub(link, s.item, s.review, s.plan).then(
            () => load(),
            (error: unknown) =>
                setState({ kind: "error", message: String(error) }),
        );
    };

    const unbridge = (stub: StubInfo) => {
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
                <div class="panel">
                    <p class="error">{state.message}</p>
                    <div class="buttons">
                        <button onClick={load}>Try again</button>
                    </div>
                </div>
            );
        case "not-in-reviews":
            return (
                <button disabled title="Add it to your Bunpro reviews first">
                    Not in your reviews
                </button>
            );
        case "bridged":
            return state.open ? (
                <Stats
                    state={state}
                    onClose={() => setState({ ...state, open: false })}
                    onUnbridge={() =>
                        setState({
                            kind: "unbridge",
                            item: state.item,
                            stub: state.stub,
                            review: state.review,
                        })
                    }
                />
            ) : (
                <button onClick={() => setState({ ...state, open: true })}>
                    In Anki ✓
                </button>
            );
        case "creating":
            return <button disabled>Creating stub…</button>;
        case "unbridge":
            return (
                <ConfirmUnbridge
                    state={state}
                    onCancel={load}
                    onUnbridge={() => unbridge(state.stub)}
                />
            );
        case "unbridging":
            return <button disabled>Deleting stub…</button>;
        case "ready":
            return (
                <button
                    class="primary"
                    onClick={() => setState({ ...state, kind: "confirm" })}
                >
                    Bridge to Anki
                </button>
            );
        case "confirm":
            return (
                <Confirm
                    state={state}
                    onCancel={() => setState({ ...state, kind: "ready" })}
                    onCreate={() => create(state)}
                />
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
                                {review.streak === 12
                                    ? "Master+: comes back on Bunpro's own schedule, maybe before Anki's due date"
                                    : "Master+ review: once mastered, it comes back on Bunpro's own schedule, maybe before Anki's due date"}{" "}
                                (not tested with the bridge)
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
        <div class="panel">
            <h3>{item.title} in Anki</h3>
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
                    No FSRS answer yet: stability and difficulty are what Anki
                    will derive from the interval and ease on the first answer.
                </p>
            )}
            {mismatch && (
                <p class="error">
                    The stub points to review {stub.reviewId}, but this item's
                    review is now {review.id}. Run Settings → Set up again →
                    Link existing to update it.
                </p>
            )}
            <div class="buttons">
                <button onClick={onUnbridge}>Unbridge…</button>
                <button onClick={onClose}>Close</button>
            </div>
        </div>
    );
}

function ConfirmUnbridge({
    state,
    onCancel,
    onUnbridge,
}: {
    state: Extract<State, { kind: "unbridge" }>;
    onCancel: () => void;
    onUnbridge: () => void;
}) {
    const { item, review } = state;
    return (
        <div class="panel">
            <h3>Unbridge {item.title}</h3>
            <table>
                <tbody>
                    <BunproRow review={review} />
                </tbody>
            </table>
            <p>
                Deletes the stub in Anki, with its review history. Bunpro keeps
                the item where it is and schedules it itself from now on.
            </p>
            {review?.streak === MASTER_STAGE && !review.recurringMastered && (
                <p class="hint">
                    It's mastered on Bunpro, so Bunpro won't show it again
                    unless you reset it.
                </p>
            )}
            <p class="hint">Close Anki's Browser and editor first.</p>
            <div class="buttons">
                <button onClick={onCancel}>Cancel</button>
                <button class="primary" onClick={onUnbridge}>
                    Delete stub
                </button>
            </div>
        </div>
    );
}

function Confirm({
    state,
    onCancel,
    onCreate,
}: {
    state: Extract<State, { kind: "confirm" }>;
    onCancel: () => void;
    onCreate: () => void;
}) {
    const { item, review, plan, deckName } = state;
    return (
        <div class="panel">
            <h3>Bridge {item.title} to Anki</h3>
            <table>
                <tbody>
                    <BunproRow review={review} />
                    <tr>
                        <th>Anki stub</th>
                        <td>
                            interval {plan.ivl} d, due{" "}
                            {plan.dueInDays === 0
                                ? "today"
                                : `in ${plan.dueInDays} d`}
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
                    Never answered on Bunpro (e.g. marked known): difficulty
                    assumes one Good answer.
                </p>
            )}
            {plan.mastered && (
                <p class="hint">
                    Mastered on Bunpro: the stub is due one interval ({plan.ivl}{" "}
                    d) from now, and the script will bring the item back then.
                </p>
            )}
            <p class="hint">
                Deck: {deckName}. Close Anki's Browser and editor first.
            </p>
            <div class="buttons">
                <button onClick={onCancel}>Cancel</button>
                <button class="primary" onClick={onCreate}>
                    Create stub
                </button>
            </div>
        </div>
    );
}
