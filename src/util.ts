/** Small helpers shared across the script. */

/** `list` in slices of `size`. */
export function chunks<T>(list: readonly T[], size: number): T[][] {
    const out: T[][] = [];
    for (let i = 0; i < list.length; i += size)
        out.push(list.slice(i, i + size));
    return out;
}

/**
 * The page's <body> and <head>, or null before they're parsed: the script
 * starts at document-start, though the DOM types say they're always there.
 */
export const pageBody = (): HTMLElement | null => document.body;
export const pageHead = (): HTMLHeadElement | null => document.head;
/** <html>; null only in an empty document, which the types don't allow for. */
export const pageRoot = (): HTMLElement | null => document.documentElement;

/** "1 item", "3 items"; `many` for irregular plurals. */
export const plural = (n: number, one: string, many = `${one}s`) =>
    `${n} ${n === 1 ? one : many}`;

/**
 * The date and time, two digits each, so that all are equally long: the Log's
 * own, and every date in its entries.
 */
export function when(at: number): string {
    return new Date(at).toLocaleString(undefined, {
        day: "2-digit",
        month: "2-digit",
        year: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
    });
}

/** An error's message, for notices; anything else thrown as text. */
export const messageOf = (error: unknown): string =>
    error instanceof Error ? error.message : String(error);
