/**
 * `pnpm test:bunpro`: the script's own read requests (src/bunpro/) to the real
 * Bunpro, with checks of the replies. It changes nothing there. Covered: the
 * account, its Master+ settings, the review queue, review records, the answer
 * history, items and decks.
 *
 * Not covered: the write route (set stage, add, remove: see bunpro.write.ts),
 * the review page's own requests, and signing in with the cookie token (an
 * account API token is used).
 *
 * The queue changing between its two reads (an answer or a lesson meanwhile)
 * fails the run: an acceptable flake, run it again.
 */
import { beforeAll, expect, it } from "vitest";

import { strictIntervalModifier } from "@/bunpro/account";
import { fetchDeck, fetchDeckItems } from "@/bunpro/decks";
import { fetchHistory } from "@/bunpro/history";
import { fetchItem, fetchRecordsFor, itemKey } from "@/bunpro/items";
import { readReviewQueue } from "@/bunpro/queue";
import {
    isReviewableType,
    REVIEWABLE_TYPES,
    type ReviewableType,
} from "@/bunpro/reviews";
import { masterPlusWarning } from "@/bunpro/settings";
import { queueCache } from "@/storage";

import {
    historyProblems,
    recordProblems,
    settingsProblems,
    totalProblems,
    userProblems,
} from "./checks";
import { lastReply, readToken } from "./gm";

// Where bunpro/api.ts reads the token from. Without one the file fails here,
// before any request.
const token = readToken(process.env);
Object.assign(globalThis, {
    document: { cookie: `frontend_api_token=${encodeURIComponent(token)}` },
});

/** Bunpro's N3 grammar deck: public, 220 grammar points (2026-12-25). */
const DECK = "cgwh1b";

// The account comes first, and its failure stops the rest: /user refuses a bad
// token, but other routes answer 200 as if logged out.
beforeAll(async () => {
    const problems: string[] = [];
    for (const type of REVIEWABLE_TYPES) {
        if (!((await strictIntervalModifier(type)) > 0))
            problems.push(`${type}: modifier isn't a positive number`);
    }
    problems.push(...userProblems(lastReply("GET /user")));
    expect(problems).toEqual([]);
});

it("reads the Master+ settings", async () => {
    await masterPlusWarning("later");
    expect(settingsProblems(lastReply("GET /user/advanced_settings"))).toEqual(
        [],
    );
});

it("reads the review queue, then finds it unchanged", async (ctx) => {
    const first = await readReviewQueue();
    if (first.entries.length === 0) ctx.skip("the review queue is empty");

    const problems: string[] = [];
    let previous = -Infinity;
    for (const [i, { type, nextReview }] of first.entries.entries()) {
        if (!isReviewableType(type)) problems.push(`entry ${i}: type ${type}`);
        if (Number.isNaN(nextReview))
            problems.push(`entry ${i}: nextReview is NaN`);
        if (nextReview < previous)
            problems.push(`entry ${i}: earlier than the one before`);
        previous = nextReview;
    }
    if (queueCache.load().etag === null) problems.push("no ETag came");

    const second = await readReviewQueue();
    if (!second.unchanged) problems.push("second read: not unchanged");
    if (JSON.stringify(second.entries) !== JSON.stringify(first.entries))
        problems.push("second read: other entries");
    expect(problems).toEqual([]);
});

it("reads the reviews of queued items", async (ctx) => {
    // The copy the queue scenario above kept.
    const { entries } = queueCache.load();
    const items = REVIEWABLE_TYPES.flatMap((type) =>
        entries
            .filter((entry) => entry.type === type)
            .slice(0, 5)
            .map(({ id }) => ({ type, id })),
    );
    if (items.length === 0) ctx.skip("no queued items to ask about");

    const found = await fetchRecordsFor(items);

    const problems: string[] = [];
    for (const [i, item] of items.entries()) {
        const of = found.filter(
            (f) => itemKey(f.review.item) === itemKey(item),
        );
        const name = `${item.type} item ${i}`;
        if (of.length !== 1) problems.push(`${name}: not exactly one record`);
        for (const { review, removed } of of) {
            if (removed) problems.push(`${name}: removed`);
            if (Number.isNaN(Date.parse(review.nextReview ?? "")))
                problems.push(`${name}: no parsable nextReview`);
        }
    }
    problems.push(
        ...recordProblems(lastReply("POST /reviews/hydrate_reviewables")),
    );
    expect(problems).toEqual([]);
});

it("reads the answer history", async (ctx) => {
    const history = await fetchHistory();
    const problems = ["last_24_hours", "last_session"].flatMap((route) =>
        historyProblems(lastReply(`GET /summary/${route}`)).map(
            (problem) => `${route}: ${problem}`,
        ),
    );
    expect(problems).toEqual([]);
    if (history.length === 0) ctx.skip("no review answers in the history");
});

it("reads an item of each type", async () => {
    const known: [ReviewableType, string, number][] = [
        ["Vocab", "銀行", 1030],
        ["GrammarPoint", "を機に", 994],
    ];
    const problems: string[] = [];
    for (const [type, slug, id] of known) {
        const item = await fetchItem(type, slug);
        if (item.id !== id) problems.push(`${slug}: id isn't ${id}`);
        if (item.title === "") problems.push(`${slug}: empty title`);
        if (item.slug === "") problems.push(`${slug}: empty slug`);
    }
    expect(problems).toEqual([]);
});

it("reads a deck and its items", async () => {
    const deck = await fetchDeck(DECK);
    const items = await fetchDeckItems(DECK);

    const problems: string[] = [];
    if (deck.code !== DECK) problems.push("deck: another code");
    if (deck.title === "") problems.push("deck: empty title");
    if (items.length < 100) problems.push("items: fewer than 100");
    if (new Set(items.map(itemKey)).size !== items.length)
        problems.push("items: some listed twice");
    for (const [i, item] of items.entries()) {
        if (item.type !== "GrammarPoint")
            problems.push(`item ${i}: type ${item.type}`);
        if (item.title === "") problems.push(`item ${i}: empty title`);
        if (item.slug === "") problems.push(`item ${i}: empty slug`);
    }
    // The script only warns on the console when these differ.
    problems.push(
        ...totalProblems(
            lastReply(`POST /decks/${DECK}/contents/matches`),
            items.length,
        ),
    );
    expect(problems).toEqual([]);
});
