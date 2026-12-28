/**
 * Which Bunpro account the browser is signed in to, so a link made for one
 * account isn't used with another (answers would go nowhere, and auto-bridged
 * lessons would land in the wrong deck), its SRS interval modifiers and its
 * time zone.
 */
import * as z from "@/schema";

import { BunproChangedError, bunproRequest } from "./api";
import type { ReviewableType } from "./reviews";
import { type AnkiLink, saveLink } from "@/storage";

interface BunproAccount {
    id: number;
    username: string;
    /** The SRS interval modifiers: Bunpro multiplies every stage's interval by them. */
    modifiers: Record<ReviewableType, number>;
    /** The time zone Bunpro's 3 AM is in (IANA name). */
    timeZone: string;
}

const UserResponse = z.object({
    user: z.object({
        data: z.object({
            attributes: z.object({
                id: z.number(),
                username: z.string(),
                srs_interval_modifier_grammar: z.optional(z.number()),
                srs_interval_modifier_vocab: z.optional(z.number()),
                // Any type: the bridge works without it (see timeZone).
                time_zone_iana: z.optional(z.unknown()),
            }),
        }),
    }),
});

/** Missing or not a usable factor: Bunpro's default. */
const modifier = (value: number | undefined) =>
    value !== undefined && value > 0 ? value : 1;

/** Missing or not a zone `Intl` knows: the browser's. */
function timeZone(value: unknown): string {
    if (typeof value === "string")
        try {
            new Intl.DateTimeFormat("en-US", { timeZone: value });
            return value;
        } catch {
            // Unknown here.
        }
    return new Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** Asked again after this long, so a hidden tab sees a changed modifier. */
const USER_MAX_AGE_MS = 60 * 60 * 1000;

let current: { at: number; account: Promise<BunproAccount> } | null = null;

/** The signed-in account and what the script needs of its settings (switching accounts reloads the page). */
function currentAccount(): Promise<BunproAccount> {
    const now = Date.now();
    if (current && now - current.at < USER_MAX_AGE_MS) return current.account;
    const asked = {
        at: now,
        account: bunproRequest<unknown>("GET", "/user").then((raw) => {
            const parsed = UserResponse.safeParse(raw);
            if (!parsed.success)
                throw new BunproChangedError(
                    "Bunpro's account data has an unexpected format.",
                );
            const a = parsed.data.user.data.attributes;
            return {
                id: a.id,
                username: a.username,
                modifiers: {
                    GrammarPoint: modifier(a.srs_interval_modifier_grammar),
                    Vocab: modifier(a.srs_interval_modifier_vocab),
                },
                timeZone: timeZone(a.time_zone_iana),
            };
        }),
    };
    current = asked;
    // A failure isn't kept: the next caller asks again.
    asked.account.catch(() => {
        current = null;
    });
    return asked.account;
}

/** The SRS interval modifier for an item type; fails if Bunpro can't be asked. */
export async function strictIntervalModifier(
    type: ReviewableType,
): Promise<number> {
    return (await currentAccount()).modifiers[type];
}

/** The account's time zone; fails if Bunpro can't be asked. */
export async function accountTimeZone(): Promise<string> {
    return (await currentAccount()).timeZone;
}

/**
 * The SRS interval modifier for an item type; 1 (Bunpro's default) if Bunpro
 * can't be asked. Only a starting point for a plan shown to the user.
 */
export async function intervalModifier(type: ReviewableType): Promise<number> {
    try {
        return await strictIntervalModifier(type);
    } catch {
        return 1;
    }
}

/**
 * Null if the link belongs to the signed-in account, else why the bridge is
 * paused. A link from before accounts were recorded adopts the current one.
 * If Bunpro can't be asked, the link is trusted (the action that needs
 * Bunpro fails on its own).
 */
export async function accountMismatch(link: AnkiLink): Promise<string | null> {
    let account: BunproAccount;
    try {
        account = await currentAccount();
    } catch {
        return null;
    }
    if (link.bunproUserId === undefined) {
        saveLink(
            {
                ...link,
                bunproUserId: account.id,
                bunproUsername: account.username,
            },
            { quiet: true },
        );
        return null;
    }
    if (link.bunproUserId === account.id) return null;
    const owner = link.bunproUsername ?? "another account";
    return `You're signed in to Bunpro as ${account.username}, but the Anki deck is linked to ${owner}. The bridge is paused until you sign in as ${owner} or set it up again in Settings.`;
}

let warned = false;

/** accountMismatch, notifying at most once per page load; true if paused. */
export async function pausedForAccount(
    link: AnkiLink,
    notify: (text: string) => void,
): Promise<boolean> {
    const mismatch = await accountMismatch(link);
    if (mismatch && !warned) {
        warned = true;
        notify(mismatch);
    }
    return mismatch !== null;
}

/** The signed-in account's fields for a new link; none if Bunpro can't be asked. */
export async function linkAccount(): Promise<
    Pick<AnkiLink, "bunproUserId" | "bunproUsername">
> {
    try {
        const { id, username } = await currentAccount();
        return { bunproUserId: id, bunproUsername: username };
    } catch {
        return {};
    }
}
