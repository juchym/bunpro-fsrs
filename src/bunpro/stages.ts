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

/**
 * A stage's interval in whole days (rounded down, so the stage is the one
 * stageForInterval gives for it), at least 1 (Anki review cards need one),
 * times the SRS interval modifier. With a modifier below 1 the minimum can
 * still exceed stage 3's interval: Anki intervals are whole days.
 */
export const stageDays = (stage: number, modifier = 1): number =>
    Math.max(
        1,
        Math.floor(
            ((STAGE_SECONDS[Math.min(Math.max(stage, 0), MASTER_STAGE)] ?? 0) *
                modifier) /
                86400,
        ),
    );

/**
 * The lowest stage (1 to Master) whose interval, times the SRS interval
 * modifier, is at least `days`; Master if none is. So when the bridge stops,
 * Bunpro doesn't bring the item back before Anki would.
 */
export const stageForInterval = (days: number, modifier: number): number => {
    const stage = STAGE_SECONDS.findIndex(
        (seconds, i) => i > 0 && seconds * modifier >= days * 86400,
    );
    return stage === -1 ? MASTER_STAGE : stage;
};
