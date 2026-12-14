/** AnkiConnect's two APIs, and how their failures read. */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { resetWorld, world } from "./fakes/world";

let c: typeof import("@/anki/connect");

beforeEach(async () => {
    resetWorld();
    vi.resetModules();
    c = await import("@/anki/connect");
});

const reply = (status: number, body?: unknown) =>
    world().ankiReplies.push({ status, body });

describe("requests", () => {
    it("asks Anki to be started when nothing answers", async () => {
        world().ankiDown = true;
        await expect(c.anki("deckNamesAndIds")).rejects.toThrow(
            "Can't reach AnkiConnect. Is Anki running with AnkiConnect installed?",
        );
    });

    it("asks Anki to be started when it doesn't answer in time", async () => {
        world().ankiReplies.push({ timeout: true });
        await expect(c.anki("deckNamesAndIds")).rejects.toThrow(
            "Can't reach AnkiConnect.",
        );
    });

    it("logs each request's time in development only", async () => {
        const debug = vi.spyOn(console, "debug").mockImplementation(() => {});
        await c.anki("deckNamesAndIds");
        await c.ankiRpc("collection.get");
        expect(
            debug.mock.calls.map(([line]) =>
                String(line).replace(/\d+ ms/, "N ms"),
            ),
        ).toEqual([
            "[bunpro-fsrs] N ms POST / deckNamesAndIds",
            "[bunpro-fsrs] N ms POST /api/v1 collection.get",
        ]);
        vi.stubEnv("DEV", false);
        await c.anki("deckNamesAndIds");
        expect(debug).toHaveBeenCalledTimes(2);
        vi.unstubAllEnvs();
        debug.mockRestore();
    });

    it("passes on a failure that isn't the network's", async () => {
        const refused = new Error("not allowed to connect");
        world().ankiReplies.push({ throws: refused });
        await expect(c.anki("deckNamesAndIds")).rejects.toBe(refused);
    });

    it("explains AnkiConnect's refusal and reports other statuses", async () => {
        reply(403);
        await expect(c.anki("deckNamesAndIds")).rejects.toThrow(
            "AnkiConnect refused the request.",
        );
        reply(500);
        await expect(c.ankiRpc("collection.get")).rejects.toThrow(
            "AnkiConnect responded 500",
        );
    });
});

describe("the legacy API", () => {
    it("gives the result, or Anki's error", async () => {
        expect(await c.anki("deckNamesAndIds")).toEqual({
            Default: 9,
            Bunpro: 1,
        });
        await expect(c.anki("noSuchAction")).rejects.toThrow(
            "AnkiConnect noSuchAction: unexpected AnkiConnect action noSuchAction",
        );
    });

    it.each([null, "text", { error: null }])(
        "refuses the reply %j",
        async (body) => {
            reply(200, body);
            await expect(c.anki("deckNamesAndIds")).rejects.toThrow(
                "AnkiConnect deckNamesAndIds: unexpected response",
            );
        },
    );

    it("gives null for each action of a batch that fails", async () => {
        reply(200, {
            result: [
                { result: 1, error: null },
                { result: null, error: "deck was not found" },
                null,
                { error: null },
            ],
            error: null,
        });
        expect(await c.ankiMulti([{ action: "a" }])).toEqual([
            1,
            null,
            null,
            null,
        ]);
    });
});

describe("the JSON-RPC API", () => {
    it("gives the result", async () => {
        expect(await c.ankiRpc("collection.get")).toEqual({
            scheduler: "fsrs",
        });
    });

    it("reports Anki's error, with or without a message", async () => {
        await expect(c.ankiRpc("no.such")).rejects.toThrow(
            "AnkiConnect no.such: unexpected AnkiConnect method no.such",
        );
        reply(200, { error: { code: -32601 } });
        await expect(c.ankiRpc("no.such")).rejects.toThrow(
            'AnkiConnect no.such: {"code":-32601}',
        );
    });

    it.each([null, 5, { jsonrpc: "2.0" }])(
        "refuses the reply %j",
        async (body) => {
            reply(200, body);
            await expect(c.ankiRpc("collection.get")).rejects.toThrow(
                "AnkiConnect collection.get: unexpected response",
            );
        },
    );
});
