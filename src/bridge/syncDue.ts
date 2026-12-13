/**
 * Syncing Bunpro to Anki, one way, by three rules:
 *
 * 1. Due in Anki → reviewable on Bunpro now: lower the item one stage
 *    (lowering makes it due at once; tested 2026-12-04/11).
 * 2. Not due in Anki → not reviewable on Bunpro: re-park it to Anki's due date.
 * 3. Every Bunpro answer reaches Anki: answers the stub never got (given on
 *    another device or browser) show as higher Bunpro counts; they're answered
 *    in Anki first, late (Anki dates them now).
 *
 * "Due in Anki" is Anki's own `is:due` (reviews due on Anki's day, which starts
 * at its "Next day starts at" hour; steps within the learn-ahead). Nothing
 * else counts: never the calendar date, which after midnight is already Anki's
 * next day. Re-parking keeps Bunpro's 3 AM release from coming before Anki's day starts
 * (repark.ts), so rule 1 makes items due when Anki's day begins.
 *
 * A quick check (every minute) looks at stubs due in Anki:
 * rules 3 and 1. A full check (on load and hourly, shared by all tabs) looks
 * at every stub: all three rules, and moves items Bunpro would release
 * within the next 70 minutes before Anki wants them. Both run under the forwarding lock after
 * waiting answers are sent, and skip stubs whose answers are still waiting.
 * Suspended and buried stubs are left alone.
 */
import { anki } from "@/anki/connect";
import { COUNTS_FIELD } from "@/anki/stub";
import {
    ankiDay,
    countsOf,
    dayStarts,
    readStubs,
    type Stub,
    writeCounts,
} from "@/anki/stubs";
import { accountMismatch, pausedForAccount } from "@/bunpro/account";
import {
    fetchReviewsFor,
    type ItemRef,
    itemKey,
    type ReviewState,
} from "@/bunpro/items";
import { setStreak } from "@/bunpro/streak";
import { GM_getValue, GM_setValue } from "$";
import { type AnkiLink, loadLink, loadPending } from "@/storage";
import { notify } from "@/ui/notice";
import { onPathChange } from "@/ui/page";
import { refreshDueCounts } from "@/bunpro/answers";

import { afterAnswers, applyToStub } from "./forward";
import { formatDay, repark } from "./repark";
import { plural } from "@/util";

const LAST_RUN_KEY = "syncLastRun";
const LAST_FULL_KEY = "syncLastFull";
/** Problems already reported by automatic runs ("reviewId:kind"), so each shows once. */
const WARNED_KEY = "syncWarned";
const NO_FIELD = "noCountsField";
/** Quick checks, in every open Bunpro tab. */
const POLL_MS = 60 * 1000;
/** How long a review must be unchanged on Bunpro before new counts count as answers given elsewhere. */
const SETTLE_MS = 2 * 60 * 1000;
/** Full checks, across all tabs. */
const FULL_EVERY_MS = 60 * 60 * 1000;
/**
 * A full check also moves items Bunpro releases within this long, if that's
 * before Anki wants them: the next full check (an hour on, or later in a
 * throttled tab) would come too late. Only these few, not every stub.
 */
const PREEMPT_MS = 70 * 60 * 1000;

/** This tab's sync in progress, if any. */
let current: Promise<void> | null = null;

export interface SyncReport {
    kind: "ok" | "warn";
    text: string;
}

/** Whether this tab is syncing now (an automatic or a manual run). */
export const syncRunning = (): boolean => current !== null;

/** When the last check reached Anki (any tab), or 0. */
export const lastSyncRun = (): number => GM_getValue<number>(LAST_RUN_KEY, 0);

/**
 * Automatic runs report only what they changed (and each problem once). A
 * manual run (menu, Settings) is always a full check and always reports.
 * `quiet` returns the reports without toasts (Settings shows them inline).
 */
export async function syncDue(
    options: { manual?: boolean; quiet?: boolean } = {},
): Promise<SyncReport[]> {
    const reports: SyncReport[] = [];
    const report = (kind: SyncReport["kind"], text: string) => {
        reports.push({ kind, text });
        if (!options.quiet) notify(kind, text);
    };
    const link = loadLink();
    if (!link) {
        if (options.manual)
            report("warn", "Not linked to Anki yet: open Settings to set up.");
        return reports;
    }
    if (current) {
        // An automatic run skips; a manual one waits, then does its full check.
        if (!options.manual) return reports;
        await current;
    }
    if (options.manual) {
        const mismatch = await accountMismatch(link);
        if (mismatch) {
            report("warn", mismatch);
            return reports;
        }
    } else if (await pausedForAccount(link, (text) => report("warn", text))) {
        return reports;
    }
    const run = afterAnswers(() => sync(link, !!options.manual, report));
    const mine = run.then(
        () => undefined,
        () => undefined,
    );
    current = mine;
    try {
        await run;
    } catch (error) {
        // Anki not running or Bunpro unreachable: Bunpro keeps its own schedule meanwhile.
        console.warn("[bunpro-fsrs] sync skipped:", error);
        if (options.manual)
            report(
                "warn",
                `Couldn't sync: ${error instanceof Error ? error.message : String(error)}`,
            );
    } finally {
        if (current === mine) current = null;
    }
    return reports;
}

async function sync(
    link: AnkiLink,
    manual: boolean,
    report: (kind: SyncReport["kind"], text: string) => void,
): Promise<void> {
    const now = Date.now();
    // Decided under the lock, so tabs share one full check an hour.
    const full =
        manual || now - GM_getValue<number>(LAST_FULL_KEY, 0) > FULL_EVERY_MS;
    const active = `mid:${link.noteTypeId} -is:suspended -is:buried`;
    const due = new Set(
        await anki<number[]>("findCards", { query: `${active} is:due` }),
    );
    const cards = full
        ? await anki<number[]>("findCards", { query: `${active} -is:new` })
        : [...due];
    // Recorded once Anki answered: a run cut short by a page load doesn't count.
    GM_setValue(LAST_RUN_KEY, now);
    if (cards.length === 0) {
        if (full) GM_setValue(LAST_FULL_KEY, now);
        if (manual) report("ok", "No bridged items to sync.");
        return;
    }

    const all = await readStubs(cards);
    if (all.some((stub) => !stub.countsField)) {
        // Note types from before 0.2.0 may lack it; nothing syncs without it.
        const warned = GM_getValue<string[]>(WARNED_KEY, []);
        if (manual || !warned.includes(NO_FIELD))
            report(
                "warn",
                `Not synced: the note type ${link.noteTypeName} has no ${COUNTS_FIELD} field. Add it in Anki (Tools → Manage Note Types → Fields), then sync again.`,
            );
        GM_setValue(WARNED_KEY, [NO_FIELD]);
        return;
    }
    const stubs = all.filter(
        (stub): stub is Stub & { item: ItemRef } => stub.item !== null,
    );
    // Only rule 2 (full checks) needs Anki's day; without it, those stubs
    // are reported instead.
    const [reviews, today] = await Promise.all([
        fetchReviewsFor(stubs.map((stub) => stub.item)),
        full ? ankiDay().catch(() => null) : null,
    ]);
    const byItem = new Map(reviews.map((r) => [itemKey(r.item), r]));
    /**
     * An answer captured here is on its way to the stub: leave the stub to it
     * (and the next check sees it in step). Read afresh each time, since an
     * answer may come in while Bunpro or Anki is being asked.
     */
    const waiting = (stub: Stub) =>
        loadPending().some((p) => p.reviewId === stub.reviewId);

    /** When Anki next wants the stub; null if Anki's day is unknown. */
    const wantedAt = (stub: Stub): number | null =>
        // Queue 1: intraday step, `due` in epoch seconds. Reviews (2) and
        // interday steps (3) are due on a day number.
        stub.queue === 1
            ? stub.due * 1000
            : today && dayStarts(today, stub.due);

    const made: string[] = [];
    const moved: string[] = [];
    const problems: { key: string; text: string }[] = [];
    let inStep = 0;
    for (const stub of stubs) {
        if (waiting(stub)) continue;
        const { item } = stub;
        // One item failing (a Bunpro or Anki request) doesn't stop the others.
        try {
            const review = byItem.get(itemKey(item));
            if (!review) {
                problems.push({
                    key: `${stub.reviewId}:removed`,
                    text: `${stub.name} (not in your Bunpro reviews any more; unbridge it from its page if you removed it)`,
                });
                continue;
            }
            if (review.id !== stub.reviewId) {
                // Same item, new review (e.g. reset, or removed and added again;
                // the account was checked): follow it, as Link existing would.
                // The old review's counts don't apply to the new one.
                await anki("updateNoteFields", {
                    note: {
                        id: stub.noteId,
                        fields: { ReviewId: String(review.id) },
                    },
                });
                stub.reviewId = review.id;
                stub.counts = null;
                report(
                    "ok",
                    `${stub.name}: Bunpro gave it a new review, so its stub now follows that one.`,
                );
            }

            // Rule 3: answers given elsewhere first.
            const counts = countsOf(review);
            const answered = stub.counts
                ? counts.studied - stub.counts.studied
                : 0;
            if (answered > 0 && stub.counts) {
                // Answered here meanwhile: that answer comes next.
                if (waiting(stub)) continue;
                // Bunpro counts an answer a moment before this browser hears of
                // it; one given here reaches the stub within seconds. Only a
                // review left unchanged for a while has answers from elsewhere.
                if (
                    review.updatedAt !== null &&
                    now - review.updatedAt < SETTLE_MS
                )
                    continue;
                await bringIn(
                    stub,
                    review,
                    answered,
                    counts.misses - stub.counts.misses,
                    report,
                    problems,
                );
                continue; // the next check applies rules 1 and 2
            }
            if (
                stub.counts?.studied !== counts.studied ||
                stub.counts.misses !== counts.misses
            )
                await writeCounts(stub.noteId, {
                    ...counts,
                    forwardedAt: stub.counts?.forwardedAt,
                });

            const wanted = wantedAt(stub);
            const dueInAnki = due.has(stub.cardId);
            const next =
                review.nextReview === null
                    ? null
                    : Date.parse(review.nextReview);
            const dueOnBunpro = next !== null && next <= now;
            // Rule 2 ahead of time: released soon, but before Anki wants it.
            const releasedEarlySoon =
                full &&
                !dueInAnki &&
                next !== null &&
                next - now < PREEMPT_MS &&
                wanted !== null &&
                next < wanted;

            if (dueInAnki && !dueOnBunpro) {
                // Rule 1.
                if (review.streak <= 0) {
                    problems.push({
                        key: `${review.id}:stage0`,
                        text: `${stub.name} (already at stage 0)`,
                    });
                    continue;
                }
                await setStreak(review.id, review.streak - 1);
                made.push(stub.name);
            } else if (!dueInAnki && (dueOnBunpro || releasedEarlySoon)) {
                // Rule 2.
                if (wanted === null) {
                    problems.push({
                        key: `${review.id}:nodate`,
                        text: `${stub.name} (couldn't read its due date in Anki)`,
                    });
                    continue;
                }
                const parked = await repark(item, review.id, wanted);
                moved.push(
                    parked.nextReview
                        ? `${stub.name} → ${formatDay(parked.nextReview)}`
                        : stub.name,
                );
            } else {
                inStep++;
            }
        } catch (error) {
            problems.push({
                key: `${stub.reviewId}:error`,
                text: `${stub.name} (${error instanceof Error ? error.message : String(error)})`,
            });
        }
    }

    // A full check counts once it got through (rule 2 waits an hour after it).
    if (full) GM_setValue(LAST_FULL_KEY, now);

    // Bunpro's review button and badge show the new due counts at once. Only
    // rules 1 and 2 change them: an item answered elsewhere wasn't due anyway.
    if (made.length > 0 || moved.length > 0) refreshDueCounts();
    if (made.length > 0) {
        const them = made.length === 1 ? "it" : "them";
        const hint = location.pathname.startsWith("/reviews")
            ? ` Reload to include ${them} in this session.`
            : isReviewPage(location.pathname)
              ? ` Start a review session to study ${them}.`
              : "";
        report(
            "ok",
            `Made ${plural(made.length, "item")} due on Bunpro, as in Anki (${made.join(", ")}).${hint}`,
        );
    }
    if (moved.length > 0)
        report(
            "ok",
            `Moved ${plural(moved.length, "item")} on Bunpro to Anki's due date (${moved.join("; ")}).`,
        );
    // Automatic runs report each problem once; a manual run lists them all.
    const warned = new Set(GM_getValue<string[]>(WARNED_KEY, []));
    const shown = manual
        ? problems
        : problems.filter((p) => !warned.has(p.key));
    if (shown.length > 0)
        report("warn", `Not synced: ${shown.map((p) => p.text).join("; ")}`);
    // Only the current problems: a fixed one is reported again if it recurs.
    GM_setValue(
        WARNED_KEY,
        problems.map((p) => p.key),
    );
    if (manual && made.length === 0 && moved.length === 0 && shown.length === 0)
        report(
            "ok",
            `Nothing to change: Bunpro matches Anki for ${inStep === 1 ? "the bridged item" : `all ${inStep} bridged items`}.`,
        );
}

/**
 * Rule 3: answers Bunpro has that the stub never got. Bunpro counts a miss
 * and its wrap-up re-ask as one answer (seen 2026-12-12: Again, Good took a
 * stub from 1/0 to 2/1), so a missed one is Again, Good, as in the browser,
 * and a correct one Good. Several collapse into one (missed if any was): their
 * order is unknown, and same-moment repeats would teach FSRS nothing anyway.
 */
async function bringIn(
    stub: Stub,
    review: ReviewState,
    answered: number,
    missed: number,
    report: (kind: SyncReport["kind"], text: string) => void,
    problems: { key: string; text: string }[],
): Promise<void> {
    const grades: (1 | 3)[] = missed > 0 ? [1, 3] : [3];
    const result = await applyToStub(stub, review.id, grades, { review });
    if (result.kind === "already") return;
    if (result.kind === "refused") {
        problems.push({
            key: `${review.id}:elsewhere`,
            text: `${stub.name} (answered on another device, but Anki refused it${result.blocked ? `: the stub is ${result.blocked}` : "; will retry"})`,
        });
        // A suspended or buried stub drops them, as in the browser; otherwise
        // the counts stay behind and the next check tries again.
        if (result.blocked)
            await writeCounts(stub.noteId, {
                ...countsOf(review),
                forwardedAt: stub.counts?.forwardedAt,
            });
        return;
    }
    const given =
        result.taken === 2
            ? "a miss: Again, then Good for its wrap-up"
            : grades[0] === 3
              ? "Good"
              : "Again";
    const collapsed = answered > 1;
    const partial = result.taken < grades.length;
    report(
        collapsed || partial || result.followFailed ? "warn" : "ok",
        `${stub.name}: ${answered === 1 ? "an answer" : `${answered} answers`} from another device sent to Anki${collapsed ? ` as one (${given}): their order is unknown` : ` (${given})`}${partial ? ", the rest refused" : ""}. ${result.followed}`,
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
 * On load, on every path change, when the tab becomes visible, and every
 * minute, hidden or not: a background tab keeps Bunpro in step while you
 * review on another device (browsers slow background timers, but they run).
 * A quick check is cheap when nothing is due: a couple of Anki requests;
 * Bunpro is asked only about stubs due in Anki.
 */
export function watchSyncDue(): void {
    const run = () => void syncDue();
    run();
    onPathChange(run);
    setInterval(run, POLL_MS);
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") run();
    });
}
