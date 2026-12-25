/**
 * The only items `pnpm test:bunpro:write` may change, and how. Their review
 * IDs differ per account, so the run learns them from hydrate.
 */
import type { ItemRef } from "@/bunpro/items";

export type Action = "set_streak" | "remove" | "add";

export interface Whitelisted extends ItemRef {
    title: string;
    actions: readonly Action[];
}

// Vocab only. 銀行 is in reviews, and removing it might lose what it has: only
// its stage may change. です and を were removed from reviews with no review
// done, so they may be added, moved and removed again.
export const GINKOU: Whitelisted = {
    title: "銀行",
    type: "Vocab",
    id: 1030,
    actions: ["set_streak"],
};
export const DESU: Whitelisted = {
    title: "です",
    type: "Vocab",
    id: 71552,
    actions: ["add", "set_streak", "remove"],
};
export const WO: Whitelisted = {
    title: "を",
    type: "Vocab",
    id: 103062,
    actions: ["add", "set_streak", "remove"],
};

export const WHITELIST = [GINKOU, DESU, WO];

export const whitelisted = (
    type: unknown,
    id: unknown,
): Whitelisted | undefined =>
    WHITELIST.find((item) => item.type === type && item.id === id);
