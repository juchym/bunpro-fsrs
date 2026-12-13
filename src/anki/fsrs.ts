/**
 * The parts of FSRS-6 needed to give a new stub a memory state, ported from
 * fsrs-rs (model_v6.rs).
 *
 * Anki derives a card's FSRS memory from its SM-2 interval and ease on the
 * first answer (memory_state_from_sm2). `easeFor` inverts that, so the stub
 * gets the difficulty replayed from Bunpro's pass/fail counts.
 */
export class Fsrs6 {
    private readonly w: Weights;

    constructor(
        w: readonly number[],
        /** The preset's `sm2Retention` (historical retention). */
        private readonly historicalRetention: number,
    ) {
        if (!isWeights(w))
            throw new Error(`expected 21 FSRS-6 parameters, got ${w.length}`);
        this.w = w;
    }

    initD(grade: number): number {
        return this.w[4] - Math.exp(this.w[5] * (grade - 1)) + 1;
    }

    nextD(d: number, grade: number): number {
        const w = this.w;
        const d2 = d + (-w[6] * (grade - 3) * (10 - d)) / 9;
        return clampD(w[7] * this.initD(4) + (1 - w[7]) * d2);
    }

    /**
     * D after `reviews` reviews with `fails` failures spread evenly (Bunpro
     * doesn't expose the order). Pass = Good (3), fail = Again (1).
     */
    replayD(reviews: number, fails: number): number {
        const n = Math.max(reviews, 1);
        const slots = new Set<number>();
        for (let i = 0; i < fails; i++)
            slots.add(pyRound(((i + 0.5) * n) / fails));
        let d = clampD(this.initD(slots.has(0) ? 1 : 3));
        for (let i = 1; i < n; i++) d = this.nextD(d, slots.has(i) ? 1 : 3);
        return d;
    }

    /** Anki's memory_state_from_sm2: stability for `ivl`, and the denominator for D. */
    private sm2(ivl: number): { s: number; den: number } {
        const w = this.w;
        const r = this.historicalRetention;
        const decay = -w[20];
        const s = (ivl * (0.9 ** (1 / decay) - 1)) / (r ** (1 / decay) - 1);
        const den = Math.exp(w[8]) * s ** -w[9] * Math.expm1((1 - r) * w[10]);
        return { s, den };
    }

    /** The SM-2 ease that Anki turns into difficulty `d` at interval `ivl`. */
    easeFor(d: number, ivl: number): number {
        return 1 + (11 - d) * this.sm2(ivl).den;
    }

    /** The memory state Anki derives from a card's ease and interval on its first FSRS answer. */
    stateFromSm2(
        ease: number,
        ivl: number,
    ): { stability: number; difficulty: number } {
        const { s, den } = this.sm2(ivl);
        return { stability: s, difficulty: clampD(11 - (ease - 1) / den) };
    }

    /** Probability of recall `days` after the last review (FSRS-6 forgetting curve). */
    retrievability(days: number, stability: number): number {
        const decay = -this.w[20];
        const factor = 0.9 ** (1 / decay) - 1;
        return (1 + (factor * days) / stability) ** decay;
    }
}

/** `n` numbers, as a tuple type. */
type Numbers<N extends number, T extends number[] = []> = T["length"] extends N
    ? T
    : Numbers<N, [...T, number]>;

/** FSRS-6's 21 parameters, w[0] to w[20]. */
type Weights = Readonly<Numbers<21>>;

const isWeights = (w: readonly number[]): w is Weights => w.length === 21;

const clampD = (d: number) => Math.min(10, Math.max(1, d));

/** Python's round(): halves go to the even neighbour, as in the port this was checked against. */
function pyRound(x: number): number {
    const floor = Math.floor(x);
    const diff = x - floor;
    if (diff > 0.5) return floor + 1;
    if (diff < 0.5) return floor;
    return floor % 2 === 0 ? floor : floor + 1;
}
