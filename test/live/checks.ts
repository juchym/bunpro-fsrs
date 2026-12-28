/**
 * Checks of Bunpro's replies as sent. The script reads many fields as optional
 * with a default, so a renamed one would go unnoticed: here each must be there.
 * A problem names the field and types, never the value (the account's data).
 */
import { ReviewRecord } from "@/bunpro/items";

import { WHITELIST, type Whitelisted, whitelisted } from "./whitelist";

interface Kind {
    name: string;
    is: (value: unknown) => boolean;
}

const string: Kind = { name: "string", is: (v) => typeof v === "string" };
const number: Kind = { name: "number", is: (v) => typeof v === "number" };
const boolean: Kind = { name: "boolean", is: (v) => typeof v === "boolean" };
const array: Kind = { name: "array", is: Array.isArray };

const time: Kind = {
    name: "parsable time",
    is: (v) => typeof v === "string" && !Number.isNaN(Date.parse(v)),
};

/** The format history.ts reads, on the hour. */
const hour: Kind = {
    name: 'time on the hour, "YYYY-MM-DD HH:00:00 +0000"',
    is: (v) =>
        typeof v === "string" &&
        /^\d{4}-\d\d-\d\d \d\d:00:00 [+-]\d{4}$/.test(v),
};

const stage: Kind = {
    name: "integer 0..12",
    is: (v) =>
        typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 12,
};

const answerType: Kind = {
    name: '"review" or "self_study_review"',
    is: (v) => v === "review" || v === "self_study_review",
};

const orNull = (kind: Kind): Kind => ({
    name: `${kind.name}|null`,
    is: (v) => v === null || kind.is(v),
});

const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null;

/** The value at a path like "data[0].id"; undefined if there's none. */
const at = (value: unknown, path: string): unknown =>
    path
        .split(/[.[\]]+/)
        .filter(Boolean)
        .reduce<unknown>(
            (node, key) => (isObject(node) ? node[key] : undefined),
            value,
        );

const typeName = (value: unknown): string => {
    if (value === null) return "null";
    return Array.isArray(value) ? "array" : typeof value;
};

/** A problem for each of these paths that doesn't hold its kind of value. */
const check = (reply: unknown, fields: Record<string, Kind>): string[] =>
    Object.entries(fields).flatMap(([path, kind]) => {
        const value = at(reply, path);
        return kind.is(value)
            ? []
            : [`${path}: expected ${kind.name}, got ${typeName(value)}`];
    });

/** The array at `path` (a problem if it isn't one), each element checked. */
function checkEach(
    reply: unknown,
    path: string,
    fields: Record<string, Kind>,
): string[] {
    const list = at(reply, path);
    if (!Array.isArray(list)) return check(reply, { [path]: array });
    return list.flatMap((_, i) =>
        check(
            reply,
            Object.fromEntries(
                Object.entries(fields).map(([field, kind]) => [
                    `${path}[${i}].${field}`,
                    kind,
                ]),
            ),
        ),
    );
}

/** `GET /user`. */
export const userProblems = (reply: unknown): string[] =>
    check(reply, {
        "user.data.attributes.srs_interval_modifier_grammar": number,
        "user.data.attributes.srs_interval_modifier_vocab": number,
    });

/** The object that holds `key`, wherever the reply nests it. */
function findHolder(value: unknown, key: string): object | null {
    if (!isObject(value)) return null;
    if (key in value) return value;
    for (const child of Object.values(value)) {
        const found = findHolder(child, key);
        if (found) return found;
    }
    return null;
}

/** `GET /user/advanced_settings`: one object holds both Master+ switches. */
export const settingsProblems = (reply: unknown): string[] =>
    check(
        findHolder(reply, "allow_recurring_mastered_vocab") ??
            findHolder(reply, "allow_recurring_mastered_grammar"),
        {
            allow_recurring_mastered_grammar: boolean,
            allow_recurring_mastered_vocab: boolean,
        },
    );

/** `total_due_vocab` of `GET /user/due`, wherever the reply nests it. */
export const totalDueVocab = (reply: unknown): unknown =>
    at(findHolder(reply, "total_due_vocab"), "total_due_vocab");

/** The session an answer names. */
export const sessionId = (reply: unknown): number =>
    Number(at(reply, "review_session_id"));

const SESSION_LISTS = ["pending_attempt", "pending_wrapup"];

const listEntries = (reply: unknown, list: string): unknown[] => {
    const entries = at(reply, list);
    return Array.isArray(entries) ? entries : [];
};

/** The whitelisted item an entry of a session's list is for, if it is one's. */
function entryItem(record: ReturnType<typeof ReviewRecord.safeParse>) {
    return record.success
        ? whitelisted(
              record.data.attributes.reviewable_type,
              record.data.attributes.reviewable_id,
          )
        : undefined;
}

const readEntry = (entry: unknown) => ReviewRecord.safeParse(at(entry, "data"));

/** The session's lists that hold the item. */
export const listsHolding = (reply: unknown, item: Whitelisted): string[] =>
    SESSION_LISTS.filter((list) =>
        listEntries(reply, list).some(
            (entry) => entryItem(readEntry(entry)) === item,
        ),
    );

/**
 * `GET /reviews/quiz_index?only_review=Vocab`: its shape, and no items but the
 * whitelisted, which may be missing. Other items are only counted: they may be
 * any of the account's.
 */
export function strangerProblems(reply: unknown): string[] {
    const problems = check(reply, {
        review_session_id: number,
        pending_attempt: array,
        pending_wrapup: array,
        total_pending_attempt_count: number,
        total_pending_wrapup_count: number,
    });
    const items = SESSION_LISTS.flatMap((list) => listEntries(reply, list)).map(
        (entry, i) => {
            const record = readEntry(entry);
            if (!record.success)
                problems.push(`entry ${i}: not a review record`);
            return entryItem(record);
        },
    );
    const others = items.filter((item) => !item).length;
    if (others > 0)
        problems.push(`${others} entries aren't the expected items`);
    return problems;
}

/** A session's start while the whitelisted items are due: it holds them all. */
export const sessionProblems = (reply: unknown): string[] => [
    ...strangerProblems(reply),
    ...WHITELIST.filter((item) => listsHolding(reply, item).length === 0).map(
        (item) => `${item.title} isn't in either list`,
    ),
];

/** `POST /reviews/hydrate_reviewables`, for items that are in reviews. */
export const recordProblems = (reply: unknown): string[] =>
    checkEach(reply, "data", {
        id: string,
        "attributes.reviewable_type": string,
        "attributes.reviewable_id": number,
        "attributes.streak": stage,
        "attributes.next_review": string,
        "attributes.times_studied": number,
        "attributes.accuracy": orNull(number),
        "attributes.is_recurring_mastered": boolean,
        "attributes.complete": boolean,
        "attributes.updated_at": time,
        "attributes.started_studying_at": orNull(time),
        "attributes.review_misses": number,
        "attributes.is_fsrs": boolean,
    });

/** `GET /summary/...`. The script drops an unknown answer type silently. */
export const historyProblems = (reply: unknown): string[] => [
    ...checkEach(reply, "history_objects", {
        type: answerType,
        status: boolean,
        time: hour,
    }),
    ...checkEach(reply, "review_sessions.data", { id: string }),
];

/** `POST /decks/{code}/contents/matches`, against how many items were read. */
export function totalProblems(reply: unknown, read: number): string[] {
    const problems = check(reply, { total: number });
    if (problems.length === 0 && at(reply, "total") !== read)
        problems.push("total: differs from the number of items read");
    return problems;
}
