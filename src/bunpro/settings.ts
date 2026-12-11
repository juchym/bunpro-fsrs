/** Bunpro settings the bridge cares about but doesn't change. */
import { bunproRequest } from "./api";

/** Finds the object that holds `key`, wherever the response nests it. */
function findHolder(
    value: unknown,
    key: string,
): Record<string, unknown> | null {
    if (value === null || typeof value !== "object") return null;
    if (key in value) return value as Record<string, unknown>;
    for (const child of Object.values(value)) {
        const found = findHolder(child, key);
        if (found) return found;
    }
    return null;
}

/**
 * A warning if Master+ (recurring mastered reviews) is on for either type, or
 * null. Untested with the bridge. Seen 2026-12-11: reviews created while
 * Master+ is on get `is_recurring_mastered` at once (stage 0), older reviews
 * don't (answering or set_streak to stage 12 left the flag false), and "Mark
 * as mastered" sets it. A flagged item at stage 12 comes back on the recurring
 * schedule; set_streak keeps the flag.
 */
export async function masterPlusWarning(): Promise<string | null> {
    const raw = await bunproRequest<unknown>("GET", "/user/advanced_settings");
    const s = findHolder(raw, "allow_recurring_mastered_vocab");
    if (!s) return null;
    const on = [
        s.allow_recurring_mastered_grammar === true && "grammar",
        s.allow_recurring_mastered_vocab === true && "vocab",
    ].filter(Boolean);
    if (on.length === 0) return null;
    return `Master+ is on for ${on.join(" and ")}. The bridge isn't tested with Master+: Master+ items come back on Bunpro on their own schedule, which may be before Anki's due date (their answers still go to Anki, as early reviews).`;
}
