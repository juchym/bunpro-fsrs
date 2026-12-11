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

/** A stage's interval in whole days, at least 1 (Anki review cards need one). */
export const stageDays = (stage: number): number =>
    Math.max(
        1,
        Math.round(
            STAGE_SECONDS[Math.min(Math.max(stage, 0), MASTER_STAGE)] / 86400,
        ),
    );
