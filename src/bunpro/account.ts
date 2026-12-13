/**
 * Which Bunpro account the browser is signed in to, so a link made for one
 * account isn't used with another (answers would go nowhere, and auto-bridged
 * lessons would land in the wrong deck).
 */
import * as z from "@/schema";

import { bunproRequest } from "./api";
import { type AnkiLink, saveLink } from "@/storage";

export interface BunproAccount {
    id: number;
    username: string;
}

const UserResponse = z.object({
    user: z.object({
        data: z.object({
            attributes: z.object({ id: z.number(), username: z.string() }),
        }),
    }),
});

let current: Promise<BunproAccount> | null = null;

/** The signed-in account, asked once per page load (switching reloads the page). */
export function currentAccount(): Promise<BunproAccount> {
    current ??= bunproRequest<unknown>("GET", "/user").then((raw) => {
        const { id, username } = UserResponse.parse(raw).user.data.attributes;
        return { id, username };
    });
    current.catch(() => {
        current = null;
    });
    return current;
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
