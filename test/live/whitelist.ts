/**
 * The only items `pnpm test:bunpro:write` may change. Their review IDs differ
 * per account, so the run learns them from hydrate.
 *
 * Each must be vocab, removed from reviews, with nothing counted: the run adds
 * it and removes it again, which resets it completely. On another account, swap
 * the words here; nothing else names them.
 */
import type { ItemRef } from "@/bunpro/items";

export interface Whitelisted extends ItemRef {
    title: string;
    type: "Vocab";
}

// At least two: the answers need one for each way a copy arrives. Not readonly:
// the tests reorder and extend it.
export const WHITELIST: [Whitelisted, Whitelisted, ...Whitelisted[]] = [
    { title: "です", type: "Vocab", id: 71552 },
    { title: "を", type: "Vocab", id: 103062 },
];

export const whitelisted = (
    type: unknown,
    id: unknown,
): Whitelisted | undefined =>
    WHITELIST.find((item) => item.type === type && item.id === id);
