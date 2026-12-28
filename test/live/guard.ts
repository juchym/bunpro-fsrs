/**
 * What `pnpm test:bunpro:write` may send beyond the reads: the account is a
 * real one, and a wrong write loses review data that can't be restored. So each
 * request is matched whole, and anything not spelled out here is refused.
 */
import type { ItemRef, ReviewFound } from "@/bunpro/items";
import { MASTER_STAGE } from "@/bunpro/stages";

import { type Whitelisted, whitelisted } from "./whitelist";

const API = "https://api.bunpro.jp/api/frontend";

// Compared with the URL as given, so no "..", escape or query gets through.
const PATCH_URL = `${API}/reviews/update_via_action_type`;
const SESSION_URL = `${API}/reviews/quiz_index?only_review=Vocab`;
const DUE_URL = `${API}/user/due`;
const answerUrl = (id: number) => `${API}/reviews/${id}/update`;

// What the run's scenarios need, and no more: a session each for the five that
// answer (two for the one that opens a new one), and their answers
// (4 + 8 + 3 + 4 + 5, in the live file's order).
const MAX_SESSIONS = 6;
const MAX_ANSWERS = 24;

/** The actions of the PATCH route. */
type Action = "set_streak" | "remove" | "add";

/** The keys of each action's body, sorted: no more, no fewer. */
const KEYS: Record<Action, string> = {
    set_streak: "action_type,new_streak,review_ids",
    remove: "action_type,deck_id,review_ids,reviewables",
    add: "action_type,deck_id,reviewables",
};

/** An answer's keys, as Bunpro's page sends them; a miss has its text too. */
const PASS_KEYS =
    "correct,deck_id,fsrs_input,loaded_review_ids,only_review,review_session_id";
const MISS_KEYS =
    "correct,deck_id,fsrs_input,incorrect_answer,loaded_review_ids,only_review,review_session_id";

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

export interface WriteGuard {
    /**
     * Lets writes name the review hydrate gave for a whitelisted item. Throws
     * unless it's removed from reviews with nothing counted: the run resets it.
     */
    register: (item: ItemRef, found: ReviewFound) => void;
    /** Lets answers name the session just opened, and no earlier one. */
    openedSession: (id: number) => void;
    /** Null if the request may be sent, else why not (never quoting it). */
    refusal: (
        method: string,
        url: string,
        body: string | undefined,
    ) => string | null;
}

/** One permission, for one run: its sessions and answers are limited. */
export function writeGuard(): WriteGuard {
    const reviews = new Map<number, Whitelisted>();
    let sessions = 0;
    let answers = 0;
    let sessionId: number | null = null;

    const registered = (ids: unknown): Whitelisted | undefined => {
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
            if (!registered(field("review_ids")))
                return "review_ids isn't one registered review ID";
            const stage = field("new_streak");
            // 0 is a new item's: the script lowers to it too.
            return typeof stage === "number" &&
                Number.isInteger(stage) &&
                stage >= 0 &&
                stage <= MASTER_STAGE
                ? null
                : "new_streak isn't an integer 0..12";
        }

        if (field("deck_id") !== null) return "deck_id isn't null";
        const pair = only(field("reviewables"));
        const item =
            Array.isArray(pair) && pair.length === 2
                ? whitelisted(pair[0], pair[1])
                : undefined;
        if (!item) return "reviewables isn't one whitelisted item";
        if (action === "remove")
            return registered(field("review_ids")) === item
                ? null
                : "review_ids isn't the registered review of that item";
        return [...reviews.values()].includes(item)
            ? null
            : "no review is registered for that item";
    }

    function answerRefusal(body: string | undefined): string | null {
        const sent = parseObject(body);
        if (!sent) return "the body isn't a JSON object";
        const field = (key: string): unknown => Reflect.get(sent, key);
        const correct = field("correct");
        if (typeof correct !== "boolean") return "correct isn't a boolean";
        if (
            Object.keys(sent).sort().join() !==
            (correct ? PASS_KEYS : MISS_KEYS)
        )
            return "not exactly the keys of an answer";
        if (!correct && typeof field("incorrect_answer") !== "string")
            return "incorrect_answer isn't a string";
        if (sessionId === null || field("review_session_id") !== sessionId)
            return "review_session_id isn't the newest session this run opened";
        if (field("fsrs_input") !== null) return "fsrs_input isn't null";
        if (field("deck_id") !== null) return "deck_id isn't null";
        if (field("only_review") !== "Vocab") return "only_review isn't Vocab";
        const loaded = field("loaded_review_ids");
        if (
            !Array.isArray(loaded) ||
            loaded.length === 0 ||
            !loaded.every((id) => typeof id === "number" && reviews.has(id))
        )
            return "loaded_review_ids aren't registered IDs";
        if (answers >= MAX_ANSWERS) return `${MAX_ANSWERS} answers were sent`;
        answers++;
        return null;
    }

    return {
        openedSession(id) {
            sessionId = id;
        },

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
            if (!removed || review.timesStudied || review.pendingMisses)
                throw new Error(
                    `Not registered: ${item.type} ${item.id} is in reviews or has something counted`,
                );
            reviews.set(review.id, entry);
        },

        refusal(method, url, body) {
            if (method === "PATCH" && url === PATCH_URL)
                return bodyRefusal(body);
            if (method === "GET" && url === DUE_URL) return null;
            if (method === "GET" && url === SESSION_URL) {
                if (sessions >= MAX_SESSIONS)
                    return `${MAX_SESSIONS} review sessions were opened`;
                sessions++;
                sessionId = null;
                return null;
            }
            if (
                method === "POST" &&
                [...reviews.keys()].some((id) => url === answerUrl(id))
            )
                return answerRefusal(body);
            return "not a request the write run makes";
        },
    };
}
