/**
 * What `pnpm test:bunpro:write` may send beyond the reads: the account is a
 * real one, and a wrong write loses review data that can't be restored. So each
 * request is matched whole, and anything not spelled out here is refused.
 */
import type { ItemRef, ReviewFound } from "@/bunpro/items";
import { MASTER_STAGE } from "@/bunpro/stages";

import { type Action, type Whitelisted, whitelisted } from "./whitelist";

const API = "https://api.bunpro.jp/api/frontend";

// Compared with the URL as given, so no "..", escape or query gets through.
const PATCH_URL = `${API}/reviews/update_via_action_type`;
const SESSION_URL = `${API}/reviews/quiz_index?only_review=Vocab`;
const DUE_URL = `${API}/user/due`;

/** The keys of each action's body, sorted: no more, no fewer. */
const KEYS: Record<Action, string> = {
    set_streak: "action_type,new_streak,review_ids",
    remove: "action_type,deck_id,review_ids,reviewables",
    add: "action_type,deck_id,reviewables",
};

const isAction = (value: unknown): value is Action =>
    typeof value === "string" && Object.hasOwn(KEYS, value);

/** The element of an array of one; undefined for anything else. */
const only = (value: unknown): unknown =>
    Array.isArray(value) && value.length === 1 ? value[0] : undefined;

function parseObject(body: string | undefined): object | null {
    try {
        const value: unknown = JSON.parse(body ?? "");
        return typeof value === "object" &&
            value !== null &&
            !Array.isArray(value)
            ? value
            : null;
    } catch {
        return null;
    }
}

interface Registered {
    item: Whitelisted;
    /**
     * The highest stage it may be set to: the one it had at the start, or any
     * if it wasn't in reviews then.
     */
    maxStage: number;
}

export interface WriteGuard {
    /** Lets writes name the review hydrate gave for a whitelisted item. */
    register: (item: ItemRef, found: ReviewFound) => void;
    /** Null if the request may be sent, else why not (never quoting it). */
    refusal: (
        method: string,
        url: string,
        body: string | undefined,
    ) => string | null;
}

/** One permission, for one run: it opens at most one review session. */
export function writeGuard(): WriteGuard {
    const reviews = new Map<number, Registered>();
    let sessionOpened = false;

    const registered = (ids: unknown): Registered | undefined => {
        const id = only(ids);
        return typeof id === "number" ? reviews.get(id) : undefined;
    };

    function bodyRefusal(body: string | undefined): string | null {
        const sent = parseObject(body);
        if (!sent) return "the body isn't a JSON object";
        const field = (key: string): unknown => Reflect.get(sent, key);
        const action = field("action_type");
        if (!isAction(action)) return "another action_type";
        if (Object.keys(sent).sort().join() !== KEYS[action])
            return "not exactly the keys of its action_type";

        if (action === "set_streak") {
            const review = registered(field("review_ids"));
            if (!review?.item.actions.includes(action))
                return "review_ids isn't one registered review ID";
            const stage = field("new_streak");
            if (
                typeof stage !== "number" ||
                !Number.isInteger(stage) ||
                stage < 1 ||
                stage > MASTER_STAGE
            )
                return "new_streak isn't an integer 1..12";
            return stage > review.maxStage
                ? "new_streak is above the stage at the start"
                : null;
        }

        if (field("deck_id") !== null) return "deck_id isn't null";
        const pair = only(field("reviewables"));
        const item =
            Array.isArray(pair) && pair.length === 2
                ? whitelisted(pair[0], pair[1])
                : undefined;
        if (!item?.actions.includes(action))
            return `reviewables isn't one item that allows ${action}`;
        if (action === "remove")
            return registered(field("review_ids"))?.item === item
                ? null
                : "review_ids isn't the registered review of that item";
        return [...reviews.values()].some((review) => review.item === item)
            ? null
            : "no review is registered for that item";
    }

    return {
        register(item, { review, removed }) {
            const entry = whitelisted(item.type, item.id);
            if (
                !entry ||
                review.item.type !== entry.type ||
                review.item.id !== entry.id
            )
                throw new Error(
                    `Not registered: ${item.type} ${item.id} isn't whitelisted, or the record is another item's`,
                );
            reviews.set(review.id, {
                item: entry,
                maxStage: removed ? MASTER_STAGE : review.streak,
            });
        },

        refusal(method, url, body) {
            if (method === "PATCH" && url === PATCH_URL)
                return bodyRefusal(body);
            if (method === "GET" && url === DUE_URL) return null;
            if (method === "GET" && url === SESSION_URL) {
                if (sessionOpened) return "one review session was opened";
                sessionOpened = true;
                return null;
            }
            return "not a request the write run makes";
        },
    };
}
