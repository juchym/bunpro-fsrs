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
            ((STAGE_SECONDS[Math.min(Math.max(stage, 0), MASTER_STAGE)] ?? 0) *
                modifier) /
                86400,
        ),
    );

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
