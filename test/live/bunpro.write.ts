/**
 * `pnpm test:bunpro:write`: the script's write route and the start of a review
 * session on the real Bunpro. It CHANGES 銀行, です and を (vocab) on the account
 * (the whitelist: whitelist.ts, enforced by guard.ts) and then puts them back;
 * 銀行's next review is counted anew. Close all Bunpro tabs first: the script
 * there would undo the changes.
 */
import { afterAll, beforeAll, it } from "vitest";

import { readToken } from "./gm";
import {
    add,
    climb,
    lower,
    prepare,
    raise,
    remove,
    restore,
    reviewSession,
    type Run,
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

it("adds です and を", () => add(run()));

it("lowers 銀行 to stage 1", () => lower(run()));

it("opens a review session", async (ctx) => {
    const reason = await reviewSession();
    if (reason !== null) ctx.skip(reason);
});

it("raises 銀行 to its stage", () => raise(run()));

it("takes です through every stage", () => climb(run()));

it("removes です and を", () => remove(run()));
