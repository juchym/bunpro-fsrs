/**
 * `pnpm test:bunpro:write`: the script's write route, review sessions and
 * answers on the real Bunpro. It CHANGES the whitelisted vocab on the account
 * (whitelist.ts, enforced by guard.ts) and then removes it from reviews again.
 * Close all Bunpro tabs first: the script there would undo the changes.
 */
import { afterAll, beforeAll, it } from "vitest";

import { readToken } from "./gm";
import {
    answerAfterMisses,
    answerAfterStageChange,
    answerCorrectly,
    passMovedInNewSession,
    passMovedInSession,
    prepare,
    restore,
    type Run,
    stages,
} from "./scenarios";

// Where bunpro/api.ts reads the token from. Without one the file fails here,
// before any request.
const token = readToken(process.env);
Object.assign(globalThis, {
    document: { cookie: `frontend_api_token=${encodeURIComponent(token)}` },
});

let prepared: Run | undefined;

function run(): Run {
    if (!prepared) throw new Error("Not prepared.");
    return prepared;
}

beforeAll(async () => {
    prepared = await prepare();
});

afterAll(async () => {
    if (prepared) await restore(prepared);
});

it("takes an item through every stage and down again", () => stages(run()));

it("counts a correct answer sent twice once, and keeps it", async (ctx) => {
    const reason = await answerCorrectly(run());
    if (reason !== null) ctx.skip(reason);
});

it("counts misses and their wrap-up, sent twice", async (ctx) => {
    const reason = await answerAfterMisses(run());
    if (reason !== null) ctx.skip(reason);
});

it("keeps counting an answer after the item's stage changed in an open session", async (ctx) => {
    const reason = await answerAfterStageChange(run());
    if (reason !== null) ctx.skip(reason);
});

it("shows an item in wrap-up whose stage is changed, passed in the same session", async (ctx) => {
    const reason = await passMovedInSession(run());
    if (reason !== null) ctx.skip(reason);
});

it("shows an item in wrap-up whose stage is changed, in a new session", async (ctx) => {
    const reason = await passMovedInNewSession(run());
    if (reason !== null) ctx.skip(reason);
});
