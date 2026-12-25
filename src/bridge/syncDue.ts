/**
 * Syncing Bunpro to Anki, one way: Anki decides the schedule and Bunpro
 * follows, by the rules of INVARIANTS.md:
 *
 * 1. Not new in Anki → in reviews on Bunpro: an item removed from them is added
 *    back (and parked, if Anki isn't due for it). To stop studying an item,
 *    unbridge it.
 * 2. New in Anki (its card was reset) → not in reviews on Bunpro: it is
 *    removed, and comes back as a lesson. A card never scheduled wasn't reset:
 *    it is only reported.
 * 3. Every answer Bunpro counted has reached Anki: answers the stub never got
 *    (given on another device or browser) show as higher Bunpro counts; they're
 *    queued like answers given here and sent to Anki first, late (Anki dates
 *    them now). Bunpro's history (the last 24 hours and the last session) gives
 *    each answer as it was given; older ones are inferred from the counts.
 *    Each of these sources can be switched off in Experiments (storage.ts).
 * 4. Due in Anki → due on Bunpro: lower the item one stage (lowering makes it
 *    due at once; tested 2026-12-04/11); at stage 0, raise it first.
 * 5. Not due in Anki, nor in a (re)learning step → not due on Bunpro: park it
 *    at the stage of rule 6 (repark.ts).
 * 6. Such an item is at the stage Anki's interval gives: the lowest at least as
 *    long (Later) or the highest no longer (Earlier; the Settings choice).
 *
 * An item mid-wrap-up on Bunpro, or one Bunpro schedules with its own FSRS,
 * isn't moved.
 *
 * These are the events in events.ts. For each stub, this reads both sides,
 * detect.ts (pure) decides which events it has, handle.ts carries them out,
 * and the outcomes become the notices here.
 *
 * "Due in Anki" is Anki's own `is:due` (reviews due on Anki's day, which starts
 * at its "Next day starts at" hour; steps within the learn-ahead). Nothing
 * else counts: never the calendar date, which after midnight is already Anki's
 * next day. Bunpro's release (3 AM with daily timing)
 * may come before Anki's day starts; rule 4 then makes items due when Anki's
 * day begins.
 *
 * A quick check (every minute) looks at stubs due or new in Anki: rules 1
 * to 4. A full check (on load and hourly, shared by all tabs) looks at every
 * stub: all six rules. Both run under the forwarding lock after
 * waiting answers are sent, and skip stubs whose answers are still waiting.
 * Suspended and buried stubs are checked like any other: never due in Anki.
 *
 * Bunpro's review queue is read in a quick check (once a minute across tabs,
 * and at once after a change we know of: see queueChanged) and kept. In every
 * quick check, the items due on Bunpro by the kept queue's times, whose stubs
 * aren't due in Anki, are checked like a change made on its page
 * (queueWatch.ts). So a change made on another device, or an item Bunpro
 * releases before Anki wants it, is followed within a minute, not at the next
 * full check.
 *
 * Bunpro's page holds its reads of the due counts while a sync runs
 * (syncsSettled), so they show the counts after it.
 *
 * When a review session starts on this computer, Bunpro's page holds its
 * request for the items (shim.ts) until a quick check has run, so the session
 * loads what Anki has due.
 *
 * Every call of syncDue writes one debug line (checkLine.ts), so a late move
 * can be traced: a check that changes nothing says nothing else.
 *
 * A change made on Bunpro's page (reset, remove, set stage) is checked at once, for
 * the reviews it names only, by all six rules as in a full check. That
 * doesn't count as a full check. A request found while another sync runs
 * waits for it.
 *
 * A failed automatic run is logged once, until a full check gets through: at
 * once if Bunpro changed, else after an hour. A manual run always says.
 */
import { anki } from "@/anki/connect";
import { STATE_FIELD, UPGRADE_HINT } from "@/anki/stub";
import {
    ankiDay,
    cardsWithReviews,
    readStubs,
    reviewRows,
    type Stub,
} from "@/anki/stubs";
import {
    accountMismatch,
    pausedForAccount,
    strictIntervalModifier,
} from "@/bunpro/account";
import { BunproChangedError, BunproSignedOutError } from "@/bunpro/api";
import { fetchHistory, type HistoryEntry } from "@/bunpro/history";
import { fetchRecordsFor, type ItemRef, itemKey } from "@/bunpro/items";
import {
    type AnkiLink,
    lastFullSyncAt,
    lastSyncRunAt,
    loadLink,
    onLinkChanged,
    loadAnswers,
    loadExperiments,
    type Recover,
    reportedProblems,
    stageRule,
    syncFailure,
} from "@/storage";
import { getStatus, markSynced, tracked } from "@/status";
import { notify } from "@/ui/notice";
import { onPathChange } from "@/ui/page";
import { refreshDueCounts } from "@/bunpro/answers";

import { checkLine, type CheckFacts } from "./checkLine";
import { detect } from "./detect";
import type { Problem } from "./events";
import { afterAnswers, flushPending } from "./forward";
import {
    handleAddBack,
    handleAnkiDue,
    handleAnkiNew,
    handleCounts,
    handlePark,
    handleReplaced,
    handleReset,
    handleFoundAnswers,
    type Notice,
} from "./handle";
import { isInflight } from "./inflight";
import { watchQueue } from "./queueWatch";
import { recoverSending } from "./sending";
import { forgetIgnored, ignoreUnheard, queueUnheard } from "./wrapupMisses";
import { listed, messageOf, plural } from "@/util";

const NO_FIELD = "noCountsField";
/** Quick checks, in every open Bunpro tab. */
const POLL_MS = 60 * 1000;
/** Full checks, across all tabs. */
const FULL_EVERY_MS = 60 * 60 * 1000;
/** This tab's sync in progress, if any. */
let current: Promise<void> | null = null;

export interface SyncReport {
    kind: "ok" | "warn" | "error";
    text: string;
}

type Report = (
    kind: SyncReport["kind"],
    text: string,
    recover?: Recover,
) => void;

/** Calls of syncDue in progress, from the moment each is made. */
let calls = 0;
/** Waiters for no call in progress. */
let idle: (() => void)[] = [];

/**
 * Resolves once no syncDue call is in progress, those made while it waits
 * included. Never rejects, whether or not the sync succeeded.
 */
export function syncsSettled(): Promise<void> {
    if (calls === 0) return Promise.resolve();
    return new Promise((resolve) => idle.push(resolve));
}

/** Whether this tab is syncing now (an automatic or a manual run). */
export const syncRunning = (): boolean => current !== null;

/** When the last check reached Anki (any tab), or 0. */
export const lastSyncRun = (): number => lastSyncRunAt.load();

interface SyncOptions {
    manual?: boolean;
    full?: boolean;
    only?: number[];
    beforeSession?: boolean;
    /** What started an automatic run, for its debug line. */
    trigger?: "load" | "path" | "visible" | "timer" | "link";
}

/** The debug line's name for a call that doesn't say what started it. */
function triggerOf(options: SyncOptions): string {
    if (options.trigger) return options.trigger;
    if (options.manual) return "manual";
    if (options.beforeSession) return "session";
    if (options.only) return "action";
    return options.full ? "full" : "auto";
}

/**
 * Automatic runs report only what they changed (and each problem once). A
 * manual run (menu, Settings) is always a full check and always reports,
 * unless it only found answers, which forward.ts tells as it sends them.
 * Every report is logged, and returned too (Settings shows them inline).
 * `full` makes an automatic run a full check; `only` limits it to the stubs
 * of these review IDs. `beforeSession` is a quick check for the start of a
 * review session. All three wait for a running sync instead of skipping.
 */
export async function syncDue(
    options: SyncOptions = {},
): Promise<SyncReport[]> {
    calls++;
    const facts: CheckFacts = { trigger: triggerOf(options) };
    try {
        return await tracked(() => syncOnce(options, facts));
    } finally {
        console.debug(checkLine(facts));
        if (--calls === 0) {
            const waiting = idle;
            idle = [];
            waiting.forEach((resolve) => resolve());
        }
    }
}

async function syncOnce(
    options: SyncOptions,
    facts: CheckFacts,
): Promise<SyncReport[]> {
    const reports: SyncReport[] = [];
    const report: Report = (kind, text, recover) => {
        reports.push({ kind, text });
        notify(kind, text, recover);
    };
    const link = loadLink();
    if (!link) {
        facts.ended = "not linked";
        if (options.manual)
            report("warn", "Not linked to Anki yet: open Settings to set up.");
        return reports;
    }
    if (current) {
        // A plain automatic run skips; the others wait, then do their check.
        if (
            !options.manual &&
            !options.full &&
            !options.only &&
            !options.beforeSession
        ) {
            facts.ended = "skipped, a check is running";
            return reports;
        }
        await current;
    }
    if (options.manual) {
        const mismatch = await accountMismatch(link);
        if (mismatch) {
            facts.ended = "paused, account mismatch";
            report("warn", mismatch);
            return reports;
        }
    } else if (await pausedForAccount(link, (text) => report("warn", text))) {
        facts.ended = "paused, account mismatch";
        return reports;
    }
    const run = afterAnswers(() => sync(link, options, report, facts));
    const mine = run.then(
        () => undefined,
        () => undefined,
    );
    current = mine;
    try {
        await run;
        markSynced();
    } catch (error) {
        // Anki not running or Bunpro unreachable: Bunpro keeps its own schedule meanwhile.
        console.warn("[bunpro-fsrs] sync skipped:", error);
        facts.ended = `failed: ${messageOf(error)}`;
        tellFailure(error, !!options.manual, report);
    } finally {
        if (current === mine) current = null;
    }
    return reports;
}

/** Logs a failed run, if it should be, and remembers it for the next ones. */
function tellFailure(error: unknown, manual: boolean, report: Report): void {
    const message = messageOf(error);
    if (manual) report("error", `Couldn't sync: ${message}`);
    // Not faults of syncing: the status icon shows that Anki can't be reached,
    // and signing in is up to the user.
    if (getStatus().ankiUnreachable || error instanceof BunproSignedOutError)
        return;
    const now = Date.now();
    const before = syncFailure.load();
    const told = before?.told ?? null;
    // Failures far apart say nothing of the time between (the computer slept,
    // no tab was open): the hour starts over.
    const since =
        before && now - before.last <= FULL_EVERY_MS ? before.since : now;
    const changed = error instanceof BunproChangedError;
    // A change in Bunpro is worth telling even after a failure that may pass.
    const due = changed
        ? told !== "changed"
        : told === null && now - since > FULL_EVERY_MS;
    if (!manual && due) {
        const sentence = message.replace(/\.?$/, ".");
        if (changed)
            report(
                "error",
                `Syncing stopped: ${sentence} The script may need an update: Bunpro seems to have changed. Until then Bunpro keeps its own schedule.`,
            );
        else
            report(
                "warn",
                `Syncing has failed for over an hour: ${sentence} It's tried again every minute.`,
            );
    }
    syncFailure.save({
        since,
        last: now,
        told:
            manual || due ? (changed ? "changed" : (told ?? "lasting")) : told,
    });
}

/** A full check got through: the next is an hour after it, and a failure is over. */
function fullCheckPassed(now: number): void {
    lastFullSyncAt.save(now);
    syncFailure.save(null);
}

async function sync(
    link: AnkiLink,
    options: {
        manual?: boolean;
        full?: boolean;
        only?: number[];
        /** A second look at reset items (see the end). */
        recheck?: boolean;
    },
    report: Report,
    /** Filled for the debug line; a nested check has none of its own. */
    facts: Partial<CheckFacts> = {},
): Promise<void> {
    const now = Date.now();
    const manual = !!options.manual;
    const { only } = options;
    // Decided under the lock, so tabs share one full check an hour. A check
    // of some reviews applies every rule to them, but isn't the hourly one.
    const full =
        manual ||
        !!options.full ||
        only !== undefined ||
        now - lastFullSyncAt.load() > FULL_EVERY_MS;
    facts.kind = only ? `only ${only.length}` : full ? "full" : "quick";
    if (!full)
        facts.queue = await watchQueue(link, now, (only) =>
            sync(link, { ...options, only }, report),
        );
    const counted = full && only === undefined;
    const noteType = `mid:${link.noteTypeId}`;
    const due = new Set(
        await anki<number[]>("findCards", { query: `${noteType} is:due` }),
    );
    // New stubs too: one reset in Anki has its item removed (rule 2).
    const cards = await anki<number[]>("findCards", {
        query: only
            ? `${noteType} (${only.map((id) => `"ReviewId:${id}"`).join(" OR ")})`
            : full
              ? noteType
              : `${noteType} (is:due OR is:new)`,
    });
    facts.looked = { due: due.size, cards: cards.length };
    // Recorded once Anki answered: a run cut short by a page load doesn't count.
    lastSyncRunAt.save(now);
    if (cards.length === 0) {
        if (counted) fullCheckPassed(now);
        if (manual) report("ok", "No bridged items to sync.");
        return;
    }

    const all = await readStubs(cards);
    if (all.some((stub) => !stub.stateField)) {
        // Before 0.1.4 the field didn't exist; before 1.0 it was called
        // BunproCounts. Nothing syncs without it.
        const warned = reportedProblems.load();
        if (manual || !warned.includes(NO_FIELD))
            report(
                "warn",
                `Not synced: the note type ${link.noteTypeName} has no ${STATE_FIELD} field. ${UPGRADE_HINT}; otherwise add it in Anki (Tools → Manage Note Types → Fields), then sync again.`,
            );
        reportedProblems.save([NO_FIELD]);
        return;
    }
    const stubs = all.filter(
        (stub): stub is Stub & { item: ItemRef } => stub.item !== null,
    );
    // Only parking (full checks) names the day Anki wants an item; without
    // Anki's day, the notice leaves it out.
    const [reviews, today] = await Promise.all([
        fetchRecordsFor(stubs.map((stub) => stub.item)),
        full ? ankiDay().catch(() => null) : null,
    ]);
    // Only a full check re-parks (rules 5 and 6), which needs the modifiers.
    // If Bunpro can't give them the check fails, as when it can't give the
    // reviews: a stage worked out with a wrong modifier would be worse.
    const modifiers = new Map<string, number>();
    if (full)
        for (const type of new Set(stubs.map((stub) => stub.item.type)))
            modifiers.set(type, await strictIntervalModifier(type));
    // Only a card with history can have been reset by the user.
    const newCards = stubs.filter((s) => s.cardType === 0).map((s) => s.cardId);
    const scheduled =
        newCards.length > 0
            ? await cardsWithReviews(newCards)
            : new Set<number>();
    const byItem = new Map(reviews.map((r) => [itemKey(r.review.item), r]));
    /**
     * An answer captured here is on its way to the stub, or on its way to
     * Bunpro (Bunpro may be counting it already): leave the stub to it (and
     * the next check sees it in step). Read afresh each time, since an answer
     * may come in while Bunpro or Anki is being asked.
     */
    const waiting = async (stub: Stub) =>
        (await loadAnswers()).some((p) => p.reviewId === stub.reviewId) ||
        (await isInflight(stub.reviewId));

    // Asked once, and only if some stub has answers from elsewhere. Without
    // it, the totals tell what they were.
    let history: Promise<HistoryEntry[]> | null = null;
    const historyOnce = () =>
        (history ??= fetchHistory().catch((error: unknown) => {
            console.warn("[bunpro-fsrs] couldn't read Bunpro's history", error);
            return [];
        }));

    const made: string[] = [];
    const moved: string[] = [];
    const removed: string[] = [];
    const added: { name: string; where: string }[] = [];
    const problems: Problem[] = [];
    const resetOnBunpro: number[] = [];
    let inStep = 0;
    /**
     * Whether this check has anything to tell: a report, or answers it queued,
     * which forward.ts tells as it sends them.
     */
    let told = false;
    const say: Report = (...args) => {
        told = true;
        report(...args);
    };
    /** The review IDs this check speaks for: those asked about and those of the stubs it looks at. */
    const looked = new Set(only);
    const tell = (notice: Notice) =>
        say(notice.level, notice.text, notice.recover);
    for (const stub of stubs) {
        if (await waiting(stub)) continue;
        looked.add(stub.reviewId);
        const { item } = stub;
        // One item failing (a Bunpro or Anki request) doesn't stop the others.
        try {
            // First, so detect sees the counts of a send that was cut short.
            await recoverSending(stub);
            const found = byItem.get(itemKey(item));
            const review = found?.review ?? null;
            // Out of its wrap-up: a later one is told again.
            if (review?.pendingMisses === 0) forgetIgnored(review.id);

            const plan = detect({
                stub,
                review,
                removed: found?.removed ?? false,
                dueInAnki: due.has(stub.cardId),
                hasHistory: scheduled.has(stub.cardId),
                now,
                // A quick check only looks at stubs due or new in Anki: no parking.
                modifier: modifiers.get(item.type) ?? 1,
                stageRule: stageRule.load(),
                today,
            });
            if (plan.kind === "problem") {
                problems.push(plan);
                continue;
            }
            for (const step of plan.steps) {
                switch (step.kind) {
                    case "reviewReplaced":
                        tell(await handleReplaced(stub, step));
                        break;
                    case "counts":
                        await handleCounts(stub, step);
                        break;
                    case "found":
                        for (const notice of await handleFoundAnswers(
                            stub,
                            step,
                            await historyOnce(),
                            await reviewRows(stub.cardId),
                        ))
                            tell(notice);
                        told = true;
                        break;
                    case "unheardMisses":
                        // Left alone either way (inStep follows); only the
                        // Agains aren't queued when the switch is off, which
                        // is told once.
                        if (loadExperiments().wrapups) {
                            if (await queueUnheard(stub, step.review, now))
                                told = true;
                        } else {
                            const ignored = await ignoreUnheard(
                                stub,
                                step.review,
                                now,
                            );
                            if (ignored)
                                say("ok", ignored.text, ignored.recover);
                        }
                        break;
                    case "bunproReset":
                        resetOnBunpro.push(stub.reviewId);
                        for (const notice of await handleReset(
                            stub,
                            step,
                            await historyOnce(),
                            await reviewRows(stub.cardId),
                        ))
                            tell(notice);
                        break;
                    case "ankiDue":
                        await handleAnkiDue(stub, item, step);
                        made.push(stub.name);
                        break;
                    case "ankiNew":
                        if (await handleAnkiNew(stub, item, step))
                            removed.push(stub.name);
                        else inStep++;
                        break;
                    case "addBack":
                        added.push({
                            name: stub.name,
                            where: await handleAddBack(stub, item, step),
                        });
                        break;
                    case "park":
                        moved.push(await handlePark(stub, item, step));
                        break;
                    case "problem":
                        problems.push(step);
                        break;
                    case "inStep":
                        inStep++;
                        break;
                }
            }
        } catch (error) {
            problems.push({
                kind: "problem",
                key: `${stub.reviewId}:error`,
                text: `${stub.name} (${messageOf(error)})`,
            });
        }
    }

    // The answers found above wait in the queue with any others: send them now,
    // so they reach Anki at once.
    await flushPending();

    // A full check counts once it got through (the next is an hour after it).
    if (counted) fullCheckPassed(now);

    // Bunpro's review button and badge show the new due counts at once. Rules
    // 1, 2 and 4 to 6 change them; rule 3 doesn't: an item answered elsewhere
    // wasn't due anyway.
    if (
        made.length > 0 ||
        moved.length > 0 ||
        removed.length > 0 ||
        added.length > 0
    )
        refreshDueCounts();
    if (made.length > 0) {
        const them = made.length === 1 ? "it" : "them";
        const hint = location.pathname.startsWith("/reviews")
            ? ` Reload to include ${them} in this session.`
            : isReviewPage(location.pathname)
              ? ` Start a review session to study ${them}.`
              : "";
        say(
            "ok",
            listed(
                made,
                ", ",
                (list) =>
                    `Made ${plural(made.length, "item")} due on Bunpro, as in Anki (${list}).${hint}`,
            ),
        );
    }
    if (moved.length > 0)
        say(
            "ok",
            listed(
                moved,
                "; ",
                (list) =>
                    `Moved ${plural(moved.length, "item")} on Bunpro to follow Anki (${list}).`,
            ),
        );
    if (added.length > 0)
        say(
            "ok",
            added.length === 1 && added[0]
                ? `${added[0].name} was removed from your Bunpro reviews; it's back (${added[0].where}), because Anki still schedules it. To stop studying an item, unbridge it.`
                : listed(
                      added.map(({ name, where }) => `${name}: ${where}`),
                      "; ",
                      (list) =>
                          `${plural(added.length, "item")} removed from your Bunpro reviews are back, because Anki still schedules them (${list}). To stop studying an item, unbridge it.`,
                  ),
        );
    if (removed.length > 0)
        say(
            "ok",
            removed.length === 1
                ? `${removed[0]} is new in Anki, so it was removed from your Bunpro reviews. It comes back as a Bunpro lesson.`
                : listed(
                      removed,
                      ", ",
                      (list) =>
                          `${plural(removed.length, "item")} new in Anki, so removed from your Bunpro reviews (${list}). They come back as Bunpro lessons.`,
                  ),
        );
    // Automatic runs report each problem once; a manual run lists them all.
    const warned = new Set(reportedProblems.load());
    const shown = manual
        ? problems
        : problems.filter((p) => !warned.has(p.key));
    // A step that threw is an error; the other problems are states Anki or
    // Bunpro is in, which the script leaves.
    const notSynced = (kind: SyncReport["kind"], those: Problem[]) => {
        if (those.length > 0)
            say(
                kind,
                listed(
                    those.map((p) => p.text),
                    "; ",
                    (list) => `Not synced: ${list}`,
                ),
            );
    };
    const failed = shown.filter((p) => p.key.endsWith(":error"));
    notSynced("error", failed);
    notSynced(
        "warn",
        shown.filter((p) => !failed.includes(p)),
    );
    // Only the current problems: a fixed one is reported again if it recurs.
    // A quick check or a check of some reviews only knows about those it
    // looked at (keys start with the review ID; NO_FIELD has none and stays):
    // the others are kept as they were, or a problem found by one kind of
    // check would be told again after each of the other.
    const others = counted
        ? []
        : reportedProblems
              .load()
              .filter((key) => !looked.has(Number(key.split(":")[0])));
    reportedProblems.save([...others, ...problems.map((p) => p.key)]);
    if (manual && !told)
        report(
            "ok",
            // None in step: each was left to its answers still waiting.
            inStep === 0
                ? "Nothing to change yet: answers are still on their way to Anki."
                : `Nothing to change: Bunpro matches Anki for ${inStep === 1 ? "the bridged item" : `all ${inStep} bridged items`}.`,
        );
    // Telling a reset ends that item's check (detect.ts leaves its due status
    // to the next one), and a quick check never asks about items not due in
    // Anki. So an item reset on its page is looked at again now, to follow
    // Anki at once. Once only: its counts are now the stub's.
    if (only && !options.recheck && resetOnBunpro.length > 0)
        await sync(
            link,
            { ...options, only: resetOnBunpro, recheck: true },
            report,
        );
}

/**
 * Pages where you start reviews (for the notice's hint): the review page, the
 * dashboard (due counts) and the session summary. With nothing due, Bunpro
 * redirects /reviews to /summary or /dashboard.
 */
const isReviewPage = (path: string) =>
    /^\/(reviews|summary|dashboard)(\/|$)/.test(path);

/**
 * Checks what a change made on Bunpro's page touched: the reviews it names, or
 * everything if it doesn't say (null).
 */
export const syncAfterAction = (reviewIds: number[] | null): Promise<unknown> =>
    syncDue(reviewIds ? { only: reviewIds } : { full: true });

/**
 * On load, on every path change, when the tab becomes visible, and every
 * minute, hidden or not: a background tab keeps Bunpro in step while you
 * review on another device (browsers slow background timers, but they run).
 * A quick check is cheap when nothing is due: a few Anki requests and, once a
 * minute across tabs, Bunpro's review queue. Otherwise Bunpro is asked only
 * about stubs due or new in Anki, and those the queue watch finds.
 */
export function watchSyncDue(): void {
    const run = (trigger: NonNullable<SyncOptions["trigger"]>) =>
        void syncDue({ trigger });
    run("load");
    onPathChange(() => run("path"));
    setInterval(() => run("timer"), POLL_MS);
    // A new link is checked whole at once. `full` waits for a running sync,
    // which may be for the old link, instead of skipping.
    onLinkChanged(() => {
        if (loadLink()) void syncDue({ trigger: "link", full: true });
    });
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") run("visible");
    });
}
