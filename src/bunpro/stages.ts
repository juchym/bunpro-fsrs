/** Bunpro's SRS stage intervals in seconds (from Bunpro's JS), before the user's interval modifier. */
const STAGE_SECONDS = [
    0, // 0
    4 * 3600, // 1
    8 * 3600, // 2
    86400, // 3
    2 * 86400, // 4
    4 * 86400, // 5
    8 * 86400, // 6
    12 * 86400, // 7
    24 * 86400, // 8
    48 * 86400, // 9
    96 * 86400, // 10
    176 * 86400, // 11
    730 * 86400, // 12 (Master)
] as const;

export const MASTER_STAGE = 12;

const secondsOf = (stage: number): number =>
    STAGE_SECONDS[Math.min(Math.max(stage, 0), MASTER_STAGE)] ?? 0;

/** Which side of Anki's interval the stage errs on (the "stageRule" setting). */
export type StageRule = "later" | "earlier";

/**
 * A stage's interval in whole days, at least 1 (Anki review cards need one),
 * times the SRS interval modifier. Rounded so that stageForInterval gives the
 * stage back: down under Later, up under Earlier. With a modifier below 1 the
 * minimum can still exceed stage 3's interval: Anki intervals are whole days.
 */
export const stageDays = (
    stage: number,
    modifier = 1,
    rule: StageRule = "later",
): number =>
    Math.max(
        1,
        (rule === "later" ? Math.floor : Math.ceil)(
            (secondsOf(stage) * modifier) / 86400,
        ),
    );

const DAY_MS = 24 * 60 * 60 * 1000;

/** The hour daily Review Queueing Timing floors to (see nextReviewDates). */
const DAY_START_HOUR = 3;

/** One per time zone: making a formatter costs far more than using it. */
const formats = new Map<string, Intl.DateTimeFormat>();

/** What a clock in `timeZone` reads at `at`, written as if it were UTC (ms). */
function wallTime(at: number, timeZone: string): number {
    let format = formats.get(timeZone);
    if (!format) {
        format = new Intl.DateTimeFormat("en-US", {
            timeZone,
            hourCycle: "h23",
            year: "numeric",
            month: "numeric",
            day: "numeric",
            hour: "numeric",
            minute: "numeric",
            second: "numeric",
        });
        formats.set(timeZone, format);
    }
    const parts = new Map(
        format.formatToParts(at).map((p) => [p.type, p.value]),
    );
    const part = (type: Intl.DateTimeFormatPartTypes) =>
        Number(parts.get(type));
    return Date.UTC(
        part("year"),
        part("month") - 1,
        part("day"),
        part("hour"),
        part("minute"),
        part("second"),
    );
}

/**
 * When a clock in `timeZone` reads `wall` (see wallTime). The first time if it
 * reads it twice; if a DST change skips it, as much later as was skipped.
 */
function timeOfWall(wall: number, timeZone: string): number {
    // The offsets in force on either side of a DST change near `wall`.
    const offsetAt = (at: number) => wallTime(at, timeZone) - at;
    const before = wall - offsetAt(wall - DAY_MS);
    const after = wall - offsetAt(wall + DAY_MS);
    return wallTime(before, timeZone) !== wall &&
        wallTime(after, timeZone) === wall
        ? after
        : before;
}

/**
 * The next review that setting `stage` at `now` gives, with each of Bunpro's
 * Review Queueing Timings. This assumes how Bunpro rounds a stage's date down:
 * - daily: to 3 AM in the account's time zone (seen on a real daily account
 *   for stages of a day and longer, 2026-12);
 * - hourly: to the full hour (seen for stages under a day; for longer ones
 *   assumed, not seen).
 * So daily's date is never the later one: it's the lower bound, whichever the
 * user has. Less than a day is floored to the hour with either.
 * If Bunpro dates a stage earlier than daily's here, a full check can set the
 * same stage again, once per check, until Bunpro's date (which moves on with
 * each set) reaches Anki's day.
 */
export function nextReviewDates(
    now: number,
    stage: number,
    modifier: number,
    timeZone: string,
): { daily: number; hourly: number } {
    const length = secondsOf(stage) * modifier * 1000;
    const at = now + length;
    const wall = wallTime(at, timeZone);
    const intoHour = wall % (60 * 60 * 1000);
    const hourly = at - intoHour - (at % 1000);
    if (length < DAY_MS) return { daily: hourly, hourly };
    const day = new Date(wall);
    if (day.getUTCHours() < DAY_START_HOUR)
        day.setUTCDate(day.getUTCDate() - 1);
    const dayStart = day.setUTCHours(DAY_START_HOUR, 0, 0, 0);
    return { daily: timeOfWall(dayStart, timeZone), hourly };
}

/**
 * The stage (1 to Master) for an Anki interval of `days`, with each stage's
 * interval times the SRS interval modifier.
 * Later: the lowest stage at least as long as `days`, Master if none is: if
 * the bridge stops, Bunpro errs late.
 * Earlier: the highest stage no longer than `days`, stage 1 if none is: if
 * the bridge stops, Bunpro errs early.
 */
export const stageForInterval = (
    days: number,
    modifier: number,
    rule: StageRule,
): number => {
    const seconds = days * 86400;
    if (rule === "later") {
        const stage = STAGE_SECONDS.findIndex(
            (stageSeconds, i) => i > 0 && stageSeconds * modifier >= seconds,
        );
        return stage === -1 ? MASTER_STAGE : stage;
    }
    // The stages are in order, so how many fit is the highest that does.
    const fitting = STAGE_SECONDS.filter(
        (stageSeconds, i) => i > 0 && stageSeconds * modifier <= seconds,
    ).length;
    return Math.max(1, fitting);
};
