/** Bunpro's SRS stage intervals in seconds (from Bunpro's JS), before the user's interval modifier. */
export const STAGE_SECONDS = [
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

/**
 * The highest stage the bridge parks at. FSRS never retires a card, so the
 * bridge never masters one: an Anki interval past 176 d parks at 11, and
 * syncing parks it again from then shortly before Bunpro would bring it back. That also
 * keeps Master+'s recurring schedule out of the way.
 */
export const PARK_MAX_STAGE = 11;

/** A stage's interval in whole days, at least 1 (Anki review cards need one), times the SRS interval modifier. */
export const stageDays = (stage: number, modifier = 1): number =>
    Math.max(
        1,
        Math.round(
            ((STAGE_SECONDS[Math.min(Math.max(stage, 0), MASTER_STAGE)] ?? 0) *
                modifier) /
                86400,
        ),
    );

/**
 * The highest stage (1 to PARK_MAX_STAGE) whose interval, times the SRS
 * interval modifier, is at most `days`: when the bridge stops, Bunpro then
 * errs on showing the item sooner than FSRS would, not later.
 */
export const stageForInterval = (days: number, modifier: number): number =>
    // The intervals only grow, so the stages that fit are 0 up to the answer.
    Math.max(
        1,
        STAGE_SECONDS.slice(0, PARK_MAX_STAGE + 1).filter(
            (seconds) => seconds * modifier <= days * 86400,
        ).length - 1,
    );
