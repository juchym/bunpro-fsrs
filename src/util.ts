/** Small helpers shared across the script. */

/** `list` in slices of `size`. */
export function chunks<T>(list: readonly T[], size: number): T[][] {
    const out: T[][] = [];
    for (let i = 0; i < list.length; i += size)
        out.push(list.slice(i, i + size));
    return out;
}

/** "1 item", "3 items"; `many` for irregular plurals. */
export const plural = (n: number, one: string, many = `${one}s`) =>
    `${n} ${n === 1 ? one : many}`;
