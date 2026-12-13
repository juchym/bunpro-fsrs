/**
 * The FSRS-6 port, against values worked out from fsrs-rs's own source
 * (src/model_v6.rs, src/inference.rs: init_difficulty, next_difficulty,
 * memory_state_from_sm2, current_retrievability) with its default parameters.
 * fsrs-rs computes in f32, this port in f64: they agree to about 6 digits.
 */
import { describe, expect, it } from "vitest";

import { Fsrs6 } from "@/anki/fsrs";

import { FSRS6_DEFAULTS as W } from "./fakes/world";

const fsrs = new Fsrs6(W, 0.9);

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
});
