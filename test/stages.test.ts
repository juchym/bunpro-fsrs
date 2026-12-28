/**
 * The next review a stage gives with either timing: pure, and in any time
 * zone, so instants are written in UTC.
 */
import { describe, expect, it } from "vitest";

import { nextReviewDates } from "@/bunpro/stages";

import { bunproNext, D, H, resetWorld, world } from "./fakes/world";

describe("the next review setting a stage gives", () => {
    const predict = (
        now: string,
        stage: number,
        timeZone: string,
        modifier = 1,
        rounding: "daily" | "hourly" = "daily",
    ) =>
        new Date(
            nextReviewDates(Date.parse(now), stage, modifier, timeZone)[
                rounding
            ],
        ).toISOString();

    // Stage 3 is a day: from the 12th, the 13th at the same time of day.
    it.each([
        // UTC+4: 3 AM is 23:00 UTC.
        ["Asia/Tbilisi", "2026-12-11T22:59:00Z", "2026-12-11T23:00:00.000Z"],
        ["Asia/Tbilisi", "2026-12-11T23:00:00Z", "2026-12-12T23:00:00.000Z"],
        ["Asia/Tbilisi", "2026-12-12T12:00:00Z", "2026-12-12T23:00:00.000Z"],
        // UTC+5:30: 3 AM is 21:30 UTC.
        ["Asia/Kolkata", "2026-12-11T21:29:00Z", "2026-12-11T21:30:00.000Z"],
        ["Asia/Kolkata", "2026-12-11T21:30:00Z", "2026-12-12T21:30:00.000Z"],
        // UTC-3:30: 3 AM is 06:30 UTC.
        [
            "America/St_Johns",
            "2026-12-12T06:29:00Z",
            "2026-12-12T06:30:00.000Z",
        ],
    ])("is the last 3 AM of the zone: %s from %s", (zone, now, expected) => {
        expect(predict(now, 3, zone)).toBe(expected);
    });

    // 10:00 UTC four days before, at stage 5 (4 d): the 3 AM of the target day.
    it.each([
        // Berlin goes to UTC+2 on 29 March 2026, and back on 25 October.
        ["Europe/Berlin", "2026-03-24", "2026-03-28T02:00:00.000Z"],
        ["Europe/Berlin", "2026-03-25", "2026-03-29T01:00:00.000Z"],
        ["Europe/Berlin", "2026-03-26", "2026-03-30T01:00:00.000Z"],
        ["Europe/Berlin", "2026-10-20", "2026-10-24T01:00:00.000Z"],
        ["Europe/Berlin", "2026-10-21", "2026-10-25T02:00:00.000Z"],
        ["Europe/Berlin", "2026-10-22", "2026-10-26T02:00:00.000Z"],
        // Athens skips 3 AM in March, and reads it twice in October.
        ["Europe/Athens", "2026-03-25", "2026-03-29T01:00:00.000Z"],
        ["Europe/Athens", "2026-10-21", "2026-10-25T00:00:00.000Z"],
    ])("follows DST in %s from %s", (zone, day, expected) => {
        expect(predict(`${day}T10:00:00Z`, 5, zone)).toBe(expected);
    });

    it.each([
        // Stage 2 is 8 h: the full hour, which in Kolkata is half past in UTC.
        [2, 1, "2026-12-12T18:30:00.000Z"],
        // Stage 3 at half its day.
        [3, 0.5, "2026-12-12T22:30:00.000Z"],
        // Stage 1 (4 h) six times over is a day: 3 AM.
        [1, 6, "2026-12-12T21:30:00.000Z"],
        // Stage 5 (4 d) at 1.5 is 6 d.
        [5, 1.5, "2026-12-17T21:30:00.000Z"],
    ])(
        "floors stage %i at x%d to the hour below a day, else to 3 AM",
        (stage, modifier, expected) => {
            expect(
                predict(
                    "2026-12-12T10:47:12.345Z",
                    stage,
                    "Asia/Kolkata",
                    modifier,
                ),
            ).toBe(expected);
        },
    );

    it.each([
        // UTC+5:30: a full hour there is half past in UTC.
        ["Asia/Kolkata", 3, "2026-12-13T10:30:00.000Z"],
        // UTC-3:30, at stage 5 (4 d).
        ["America/St_Johns", 5, "2026-12-16T10:30:00.000Z"],
        ["Asia/Tbilisi", 5, "2026-12-16T10:00:00.000Z"],
    ])(
        "floors to the hour with hourly timing, a day or longer: %s at %i",
        (zone, stage, expected) => {
            const now = "2026-12-12T10:47:12.345Z";
            expect(predict(now, stage, zone, 1, "hourly")).toBe(expected);
        },
    );

    it("is what Bunpro gives with either timing, daily's never later", () => {
        resetWorld();
        const zones = [
            "Pacific/Kiritimati",
            "Asia/Kolkata",
            "Europe/Athens",
            "America/St_Johns",
            "Pacific/Pago_Pago",
        ];
        // Times of day around the clock, and days around DST changes.
        const nows = ["2026-03-22", "2026-10-21", "2026-12-13"].flatMap((day) =>
            [0, 0.5, 7, 13.25, 23].map(
                (h) => Date.parse(`${day}T00:00:00Z`) + h * H + D / 7,
            ),
        );
        const wrong: unknown[] = [];
        for (const zone of zones)
            for (const modifier of [0.5, 1, 1.35]) {
                world().timeZone = zone;
                world().modifiers = { grammar: modifier };
                for (const now of nows)
                    for (let stage = 1; stage <= 11; stage++) {
                        const predicted = nextReviewDates(
                            now,
                            stage,
                            modifier,
                            zone,
                        );
                        world().rounding = "daily";
                        const daily = bunproNext(now, stage);
                        world().rounding = "hourly";
                        const hourly = bunproNext(now, stage);
                        if (
                            daily !== predicted.daily ||
                            hourly !== predicted.hourly ||
                            daily > hourly
                        )
                            wrong.push({ zone, modifier, now, stage });
                    }
            }
        expect(wrong).toEqual([]);
    });
});
