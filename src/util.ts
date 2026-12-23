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

/** How many entries a notice lists before it says "and N more". */
const LISTED = 3;

/** The first few entries; a longer list says how many more and where to find them. */
const shortList = (items: string[], separator: string) =>
    items.length <= LISTED
        ? items.join(separator)
        : `${items.slice(0, LISTED).join(separator)} and ${items.length - LISTED} more; all in the console`;

/**
 * A notice listing items. A long list is shortened in the notice, and the full
 * text goes to the console.
 */
export function listed(
    items: string[],
    separator: string,
    text: (list: string) => string,
): string {
    const short = text(shortList(items, separator));
    const full = text(items.join(separator));
    if (short !== full) console.info(`[bunpro-fsrs] ${full}`);
    return short;
}

/** An error's message, for notices; anything else thrown as text. */
export const messageOf = (error: unknown): string =>
    error instanceof Error ? error.message : String(error);
