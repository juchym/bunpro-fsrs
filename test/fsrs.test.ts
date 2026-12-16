/**
 * The FSRS-6 port, against values worked out from fsrs-rs's own source
 * (src/model_v6.rs, src/inference.rs: init_difficulty, next_difficulty,
 * memory_state_from_sm2, current_retrievability) with its default parameters.
 * fsrs-rs computes in f32, this port in f64: they agree to about 6 digits.
 */
import { describe, expect, it } from "vitest";

import { Fsrs6 } from "@/anki/fsrs";

import { FSRS6_DEFAULTS as W } from "./fakes/world";
import anki from "./fixtures/fsrs6-anki-26.11.json";

const fsrs = new Fsrs6(W, 0.9);

/** Relative closeness: Anki computes in f32, the port in f64. */
function expectClose(actual: number, expected: number, relative = 1e-4) {
    expect(Math.abs(actual - expected)).toBeLessThanOrEqual(
        relative * Math.abs(expected),
    );
}

/** An Anki-day history as the answers `replay` takes (days since the previous answer). */
function gaps(answers: { day: number; grade: number }[]) {
    return answers.map(({ day, grade }, i) => ({
        grade,
        days: day - (answers[i - 1]?.day ?? day),
    }));
}

describe("Fsrs6", () => {
    it("takes exactly 21 parameters", () => {
        expect(() => new Fsrs6(W.slice(0, 19), 0.9)).toThrow(
            "expected 21 FSRS-6 parameters, got 19",
        );
    });

    it("gives the first answer's difficulty (init_difficulty)", () => {
        expect(fsrs.initD(1)).toBeCloseTo(6.4133, 9);
        expect(fsrs.initD(3)).toBeCloseTo(2.1181039705, 9);
        // Unclamped, as fsrs-rs uses it as the mean-reversion target.
        expect(fsrs.initD(4)).toBeCloseTo(-4.7716307032, 9);
    });

    it("moves difficulty after Again or Good, clamped (next_difficulty)", () => {
        expect(fsrs.nextD(5, 1)).toBeCloseTo(8.3417623693, 9);
        expect(fsrs.nextD(5, 3)).toBeCloseTo(4.9902283693, 9);
        expect(fsrs.nextD(9.9, 1)).toBeCloseTo(9.9523590493, 9);
        expect(fsrs.nextD(10, 1)).toBeLessThanOrEqual(10);
    });

    it("derives the memory state from an SM-2 card (memory_state_from_sm2)", () => {
        const a = fsrs.stateFromSm2(2.5, 10);
        expect(a.stability).toBeCloseTo(10, 9);
        expect(a.difficulty).toBeCloseTo(6.9140552358, 9);
        // A low ease past the scale: clamped to 10.
        expect(fsrs.stateFromSm2(1.3, 3).difficulty).toBe(10);

        const b = new Fsrs6(W, 0.85).stateFromSm2(2.5, 100);
        expect(b.stability).toBeCloseTo(52.4541697505, 9);
        expect(b.difficulty).toBeCloseTo(7.4817165389, 9);
    });

    it("finds the ease Anki turns back into a difficulty", () => {
        expect(fsrs.easeFor(6.9140552358, 10)).toBeCloseTo(2.5, 9);
        for (const d of [1, 3.5, 6, 9.5])
            for (const ivl of [1, 10, 200])
                expect(
                    fsrs.stateFromSm2(fsrs.easeFor(d, ivl), ivl).difficulty,
                ).toBeCloseTo(d, 9);
    });

    it("gives the chance of recall (current_retrievability)", () => {
        expect(fsrs.retrievability(0, 10)).toBe(1);
        expect(fsrs.retrievability(10, 10)).toBeCloseTo(0.9, 9);
        expect(fsrs.retrievability(30, 10)).toBeCloseTo(0.8093881036, 9);
    });

    describe("replaying Bunpro's counts", () => {
        it.each([
            // reviews, misses, difficulty
            [0, 0, 2.1181039705],
            [1, 0, 2.1181039705],
            [10, 0, 2.056343811],
            [10, 1, 7.3369024237],
            [10, 3, 9.672419276],
            // Misses at 1.25, 3.75, 6.25, 8.75: rounded to 1, 4, 6, 9.
            [10, 4, 9.8743835226],
            [5, 5, 9.5871985876],
            [4, 2, 9.1248202124],
            [3, 1, 7.3922381323],
        ])("%i reviews, %i missed", (reviews, misses, d) => {
            expect(fsrs.replayD(reviews, misses)).toBeCloseTo(d, 9);
        });

        it.each([
            // Where Python's round() (halves to even) and Math.round differ.
            [1, 1, 6.4133],
            [0, 1, 6.4133],
            [2, 2, 6.4021150693],
        ])(
            "%i reviews, %i missed: halves round to even",
            (reviews, misses, d) => {
                expect(fsrs.replayD(reviews, misses)).toBeCloseTo(d, 9);
            },
        );
    });

    describe("stability", () => {
        const from = (stability: number, difficulty = 5) => ({
            stability,
            difficulty,
        });

        it("gives the first answer's stability, clamped (init_stability)", () => {
            for (const g of [1, 2, 3, 4]) expect(fsrs.initS(g)).toBe(W[g - 1]);
            const tiny = new Fsrs6([0.0001, ...W.slice(1)], 0.9);
            expect(tiny.initS(1)).toBe(0.001);
            expect(tiny.initS(2)).toBe(W[1]);
            for (const g of [0, 5, 1.5])
                expect(() => fsrs.initS(g)).toThrow("grade from 1 to 4");
        });

        it("grows after a pass (stability_after_success)", () => {
            const after = fsrs.step(from(10), 3, 10);
            expectClose(after.stability, 32.026729482, 1e-9);
            expectClose(after.difficulty, 4.9902283693, 1e-9);
            // Less recalled at 3 days than at 10, so it grows less.
            expectClose(
                fsrs.step(from(10), 3, 3).stability,
                18.3772033429,
                1e-9,
            );
        });

        it("applies the Hard penalty and the Easy bonus", () => {
            const hard = fsrs.step(from(10), 2, 10);
            expectClose(hard.stability, 23.2468751107, 1e-9);
            expectClose(hard.difficulty, 6.6659953693, 1e-9);
            const easy = fsrs.step(from(10), 4, 10);
            expectClose(easy.stability, 51.2538616458, 1e-9);
            expectClose(easy.difficulty, 3.3144613693, 1e-9);
        });

        it("drops after a fail (stability_after_failure)", () => {
            const after = fsrs.step(from(10), 1, 10);
            // The failure formula is below the cap of 9.5173.
            expectClose(after.stability, 1.391986973, 1e-9);
            expectClose(after.difficulty, 8.3417623693, 1e-9);
        });

        it("caps a fail at s / exp(w17 * w18) when the formula would give more", () => {
            // After 100 years at s = 1 the formula gives 1.0067; the cap 0.9517.
            expectClose(
                fsrs.step(from(1), 1, 36500).stability,
                0.9517279993,
                1e-9,
            );
            // Otherwise the formula wins: 8.16 against the cap's 951.73.
            expectClose(
                fsrs.step(from(1000), 1, 1000).stability,
                8.1599958712,
                1e-9,
            );
        });

        it("uses the short-term formula on the same day", () => {
            // Good at s = 1: sinc 1.0507 is above 1, so it grows.
            expectClose(fsrs.step(from(1), 3, 0).stability, 1.0507203746, 1e-9);
            // Good at s = 100: sinc 0.776 is below 1, so the floor keeps s.
            expect(fsrs.step(from(100), 3, 0).stability).toBe(100);
            // Hard is floored too; Again is not.
            expect(fsrs.step(from(10), 2, 0).stability).toBe(10);
            expectClose(
                fsrs.step(from(10), 1, 0).stability,
                3.0512489356,
                1e-9,
            );
            expectClose(
                fsrs.step(from(10), 4, 0).stability,
                15.5343079472,
                1e-9,
            );
        });

        it("stays within 0.001 and 36500 days", () => {
            expect(fsrs.step(from(36000), 3, 36000).stability).toBe(36500);
            const tiny = new Fsrs6(
                [...W.slice(0, 17), 5, -10, ...W.slice(19)],
                0.9,
            );
            expect(tiny.step(from(0.001), 1, 0).stability).toBe(0.001);
        });

        it("clamps the state it starts from", () => {
            expect(fsrs.step(from(0, 20), 3, 0)).toEqual(
                fsrs.step(from(0.001, 10), 3, 0),
            );
        });
    });

    describe("replaying dated answers", () => {
        it.each([
            ["default", anki.default, W],
            ["custom", anki.custom.cases, anki.custom.params],
        ])("matches Anki 26.11 with the %s parameters", (_, cases, params) => {
            const f = new Fsrs6(params, 0.9);
            for (const c of cases) {
                const state = f.replay(gaps(c.answers));
                expectClose(state.stability, c.stability);
                expectClose(state.difficulty, c.difficulty);
            }
        });

        it("needs an answer", () => {
            expect(() => fsrs.replay([])).toThrow("without an answer");
        });

        it("ignores the first answer's days", () => {
            const answers = [{ grade: 3, days: 4 }];
            expect(fsrs.replay([{ grade: 3, days: 0 }, ...answers])).toEqual(
                fsrs.replay([{ grade: 3, days: 99 }, ...answers]),
            );
        });

        it("starts from the first answer's difficulty, clamped", () => {
            expect(fsrs.replay([{ grade: 3, days: 0 }]).difficulty).toBe(
                fsrs.initD(3),
            );
            const hard = new Fsrs6([...W.slice(0, 4), 12, ...W.slice(5)], 0.9);
            expect(hard.replay([{ grade: 1, days: 0 }]).difficulty).toBe(10);
        });
    });

    describe("interval", () => {
        it("is the stability at 90% retention", () => {
            for (const s of [0.5, 10, 365])
                expectClose(fsrs.interval(s, 0.9), s, 1e-9);
        });

        it("gives the days until recall falls to the retention (next_interval)", () => {
            expectClose(fsrs.interval(10, 0.8), 33.1595978623, 1e-9);
        });

        it("is longer at lower retention and shorter at higher", () => {
            expect(fsrs.interval(10, 0.8)).toBeGreaterThan(
                fsrs.interval(10, 0.9),
            );
            expect(fsrs.interval(10, 0.95)).toBeLessThan(
                fsrs.interval(10, 0.9),
            );
        });

        it("matches the forgetting curve", () => {
            expectClose(
                fsrs.retrievability(fsrs.interval(10, 0.8), 10),
                0.8,
                1e-9,
            );
        });
    });
});
