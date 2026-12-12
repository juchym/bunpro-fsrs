/**
 * Making due: when a stub is due in Anki, lower its Bunpro item one stage so
 * Bunpro shows it in reviews (lowering makes an item due at once; tested
 * 2026-12-04/11). Answering it then goes through forwarding and re-parking.
 *
 * Follows Anki at its own precision: a review stub is due on a day, so Bunpro
 * showing the item that day (by the calendar) is on time; a (re)learning step
 * is due at a time, so a due step makes the item due now. Skipped: suspended or
 * buried stubs, and items already due on Bunpro (a relearning stub after a
 * miss: the item waits in Bunpro's wrap-up).
 */
import { anki } from "@/anki/connect";
import {
    ankiToday,
    localDate,
    type NoteFields,
    stubFields,
} from "@/anki/stubs";
import { accountMismatch, pausedForAccount } from "@/bunpro/account";
import { fetchReviewsFor } from "@/bunpro/items";
import { isReviewableType, type ReviewableType } from "@/bunpro/reviews";
import { setStreak } from "@/bunpro/streak";
import { GM_getValue, GM_setValue } from "$";
import { loadLink } from "@/storage";
import { notify } from "@/ui/notice";
import { onPathChange } from "@/ui/page";

const LAST_RUN_KEY = "makeDueLastRun";
/** Problems already reported by automatic runs ("reviewId:kind"), so each shows once. */
const WARNED_KEY = "makeDueWarned";
/** Polling interval while the tab is visible. */
const POLL_MS = 60 * 1000;

let running = false;

export interface MakeDueReport {
    kind: "ok" | "warn";
    text: string;
}

/** When the last check reached Anki (any tab), or 0. */
export const lastMakeDueRun = (): number =>
    GM_getValue<number>(LAST_RUN_KEY, 0);

/**
 * Automatic runs report only what they changed. A manual run (menu, Settings)
 * always reports, including "nothing due" and errors. `quiet` returns the reports without
 * toasts (Settings shows them inline; a toast would sit behind the dialog).
 */
export async function makeDue(
    options: { manual?: boolean; quiet?: boolean } = {},
): Promise<MakeDueReport[]> {
    const reports: MakeDueReport[] = [];
    const report = (kind: MakeDueReport["kind"], text: string) => {
        reports.push({ kind, text });
        if (!options.quiet) notify(kind, text);
    };
    const link = loadLink();
    if (import.meta.env.DEV) {
        const ago = Math.round((Date.now() - lastMakeDueRun()) / 1000);
        console.debug(
            `[bunpro-fsrs] making due: linked ${!!link}, running ${running}, last run ${ago} s ago`,
        );
    }
    if (!link) {
        if (options.manual)
            report("warn", "Not linked to Anki yet: open Settings to set up.");
        return reports;
    }
    if (running) {
        if (options.manual)
            report("warn", "Already checking for due items in this tab.");
        return reports;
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
    const now = Date.now();
    running = true;
    try {
        const cards = await anki<number[]>("findCards", {
            // Reviews due today or earlier, and (re)learning steps due now.
            query: `mid:${link.noteTypeId} is:due -is:suspended -is:buried`,
        });
        // Recorded once Anki answered: a run cut short by a page load doesn't count.
        GM_setValue(LAST_RUN_KEY, now);
        if (cards.length === 0) {
            if (options.manual)
                report("ok", "No bridged items are due in Anki.");
            return reports;
        }
        const info = await anki<
            {
                cardId: number;
                note: number;
                queue: number;
                due: number;
                fields: NoteFields;
            }[]
        >("cardsInfo", { cards });

        const stubs: {
            noteId: number;
            reviewId: number;
            type: ReviewableType;
            /** An intraday (re)learning step's due time (ms); null if due on a day. */
            stepAt: number | null;
            id: number;
            name: string;
        }[] = [];
        for (const card of info) {
            const f = stubFields(card.fields);
            if (!isReviewableType(f.reviewableType)) continue;
            stubs.push({
                noteId: card.note,
                reviewId: f.reviewId,
                type: f.reviewableType,
                // Queue 1: intraday step, `due` in epoch seconds. Interday
                // steps (queue 3) are due on a day, like reviews.
                stepAt: card.queue === 1 ? card.due * 1000 : null,
                id: f.reviewableId,
                name: f.name,
            });
        }
        const [reviews, today] = await Promise.all([
            fetchReviewsFor(stubs),
            ankiToday(),
        ]);
        const byItem = new Map(
            reviews.map((r) => [`${r.reviewableType}:${r.reviewableId}`, r]),
        );

        // The calendar date Bunpro has until, for stubs due on a day. Not
        // Anki's day end: with daily Review Queueing Timing Bunpro releases
        // at 3 AM, before a 4 AM rollover, and 3 AM tomorrow is a day late.
        // The later of Anki's and the calendar's today, so that between
        // midnight and the rollover tonight's 3 AM still counts.
        const nowDate = localDate(Date.now());
        const lastDay = today > nowDate ? today : nowDate;

        const made: string[] = [];
        let waitingCount = 0;
        const problems: { key: string; text: string }[] = [];
        for (const stub of stubs) {
            const review = byItem.get(`${stub.type}:${stub.id}`);
            if (!review) {
                problems.push({
                    key: `${stub.reviewId}:removed`,
                    text: `${stub.name} (not in your Bunpro reviews any more; unbridge it from its page if you removed it)`,
                });
                continue;
            }
            if (review.id !== stub.reviewId) {
                // Same item, new review (e.g. reset, or removed and added
                // again; the account was checked above): follow it, as Link
                // existing would.
                await anki("updateNoteFields", {
                    note: {
                        id: stub.noteId,
                        fields: { ReviewId: String(review.id) },
                    },
                });
                report(
                    "ok",
                    `${stub.name}: Bunpro gave it a new review, so its stub now follows that one.`,
                );
            }
            // A step is due at a time (is:due includes Anki's learn-ahead
            // window, so it may be minutes ahead): Bunpro showing it by then
            // is on time. A review is due on a day: Bunpro showing it today
            // (by the calendar) is on time. (A relearning stub after a miss is
            // waiting in Bunpro's wrap-up already.)
            const next =
                review.nextReview === null
                    ? null
                    : Date.parse(review.nextReview);
            const waiting =
                next === null ||
                (stub.stepAt !== null
                    ? next <= Math.max(Date.now(), stub.stepAt)
                    : localDate(next) <= lastDay);
            if (waiting) {
                waitingCount++;
                continue;
            }
            if (review.streak <= 0) {
                problems.push({
                    key: `${review.id}:stage0`,
                    text: `${stub.name} (already at stage 0)`,
                });
                continue;
            }
            await setStreak(review.id, review.streak - 1);
            made.push(stub.name);
        }

        if (made.length > 0) {
            const them = made.length === 1 ? "it" : "them";
            const hint = location.pathname.startsWith("/reviews")
                ? ` Reload to include ${them} in this session.`
                : isReviewPage(location.pathname)
                  ? ` Start a review session to study ${them}.`
                  : "";
            report(
                "ok",
                `Made ${made.length} item${made.length === 1 ? "" : "s"} due on Bunpro (${made.join(", ")}).${hint}`,
            );
        }
        // Automatic runs report each problem once; a manual run lists them all.
        const warned = new Set(GM_getValue<string[]>(WARNED_KEY, []));
        const shown = options.manual
            ? problems
            : problems.filter((p) => !warned.has(p.key));
        if (shown.length > 0)
            report(
                "warn",
                `Not made due: ${shown.map((p) => p.text).join("; ")}`,
            );
        // Only the current problems: a fixed one is reported again if it recurs.
        GM_setValue(
            WARNED_KEY,
            problems.map((p) => p.key),
        );
        if (options.manual && made.length === 0 && problems.length === 0)
            report(
                "ok",
                `Nothing to make due: ${waitingCount === 1 ? "the item due in Anki is" : `all ${waitingCount} items due in Anki are`} already due on Bunpro, or due there by the time Anki wants ${waitingCount === 1 ? "it" : "them"}.`,
            );
    } catch (error) {
        // Anki not running or Bunpro unreachable: Bunpro keeps its own schedule meanwhile.
        console.warn("[bunpro-fsrs] making due skipped:", error);
        if (options.manual)
            report(
                "warn",
                `Couldn't check: ${error instanceof Error ? error.message : String(error)}`,
            );
    } finally {
        running = false;
    }
    return reports;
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
 * minute while it is visible. Cheap when nothing is due: one Anki request;
 * Bunpro is asked only about stubs due in Anki. Hidden tabs don't poll.
 */
export function watchMakeDue(): void {
    const run = () => void makeDue();
    run();
    onPathChange(run);
    setInterval(() => {
        if (document.visibilityState === "visible") run();
    }, POLL_MS);
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") run();
    });
}
