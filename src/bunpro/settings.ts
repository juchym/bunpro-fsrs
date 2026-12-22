/** Bunpro settings the bridge cares about but doesn't change. */
import * as z from "@/schema";

import { bunproRequest } from "./api";
import type { StageRule } from "./stages";

/** The Master+ switches; anything else in their object is ignored. */
const MasterPlus = z.object({
    allow_recurring_mastered_grammar: z.optional(z.boolean()),
    allow_recurring_mastered_vocab: z.optional(z.boolean()),
});

/** Finds the object that holds `key`, wherever the response nests it. */
function findHolder(value: unknown, key: string): object | null {
    if (value === null || typeof value !== "object") return null;
    if (key in value) return value;
    for (const child of Object.values(value)) {
        const found = findHolder(child, key);
        if (found) return found;
    }
    return null;
}

/**
 * A note if Master+ (recurring mastered reviews) is on for either type, or
 * null. A bridged item is parked at Master when its Anki interval is past 176
 * days (Later) or at least 730 days (Earlier), and Master+ brings it back
 * about 242½ days after it gets there. If Anki doesn't want it then, detect.ts
 * parks it again: raising to 12 restarts the date (2026-12-22).
 * Seen 2026-12-11: reviews created while
 * Master+ is on get `is_recurring_mastered` at once (stage 0), older reviews
 * don't (answering or set_streak to stage 12 left the flag false), and "Mark
 * as mastered" sets it. A flagged item at stage 12 comes back on the recurring
 * schedule; set_streak keeps the flag.
 */
export async function masterPlusWarning(
    rule: StageRule,
): Promise<string | null> {
    const raw = await bunproRequest<unknown>("GET", "/user/advanced_settings");
    const parsed = MasterPlus.safeParse(
        findHolder(raw, "allow_recurring_mastered_vocab"),
    );
    if (!parsed.success) return null;
    const s = parsed.data;
    const on = [
        s.allow_recurring_mastered_grammar === true && "grammar",
        s.allow_recurring_mastered_vocab === true && "vocab",
    ].filter(Boolean);
    if (on.length === 0) return null;
    const master = rule === "later" ? "past 176 days" : "730 days or more";
    return `Master+ is on for ${on.join(" and ")}. A bridged item whose Anki interval is ${master} is at Master on Bunpro, and Master+ brings it back about 8 months after it gets there; if Anki doesn't want it yet, the script sets it to Master again.`;
}
