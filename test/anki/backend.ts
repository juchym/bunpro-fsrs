/**
 * What the contract scenarios run against: the real Anki's AnkiConnect, or the
 * fake in test/fakes/world.ts. A scenario is written once against `Client` and
 * registered with `scenario` or `realOnly`.
 */
import { describe, inject, it } from "vitest";

import { anki, resetWorld, STUB_TYPE_FIELDS } from "../fakes/world";

/** AnkiConnect's `{result, error}` envelope; error is the message, if any. */
interface Reply {
    result: unknown;
    error: string | null;
}

/** The two APIs of AnkiConnect, as the script calls them (src/anki/connect.ts). */
export interface Client {
    /** An action's result; throws if Anki answered with an error. */
    call<T>(action: string, params?: object): Promise<T>;
    /** The error text of an action that must fail. */
    callError(action: string, params?: object): Promise<string>;
    /** A /api/v1 method's result; throws on an error. */
    rpc<T>(method: string, params?: object): Promise<T>;
    /** The error text of a /api/v1 method that must fail. */
    rpcError(method: string, params?: object): Promise<string>;
}

/** The reply of /api/v1, in either backend, as an envelope. */
function fromRpc(body: unknown): Reply {
    const { result = null, error } = body as {
        result?: unknown;
        error?: { message: string };
    };
    return { result, error: error?.message ?? null };
}

function client(
    send: (action: string, params: object) => Promise<Reply>,
    sendRpc: (method: string, params: object) => Promise<Reply>,
): Client {
    const succeeded = (reply: Reply) => {
        if (reply.error !== null) throw new Error(reply.error);
        // Each caller says what it expects of the reply, as src/anki does.
        return reply.result as never;
    };
    const failed = (reply: Reply) => {
        if (reply.error === null)
            throw new Error(`expected an error, got ${JSON.stringify(reply)}`);
        return reply.error;
    };
    return {
        call: async (action, params = {}) =>
            succeeded(await send(action, params)),
        callError: async (action, params = {}) =>
            failed(await send(action, params)),
        rpc: async (method, params = {}) =>
            succeeded(await sendRpc(method, params)),
        rpcError: async (method, params = {}) =>
            failed(await sendRpc(method, params)),
    };
}

/** The throwaway Anki, spoken to directly (not through the script). */
export function realAnki(): Client {
    const url = inject("ankiUrl");
    const post = async (path: string, body: object): Promise<unknown> => {
        const res = await fetch(url + path, {
            method: "POST",
            body: JSON.stringify(body),
        });
        return res.json();
    };
    return client(
        async (action, params) =>
            (await post("", { action, version: 6, params })) as Reply,
        async (method, params) =>
            fromRpc(
                await post("/api/v1", {
                    jsonrpc: "2.0",
                    id: 1,
                    method,
                    params,
                }),
            ),
    );
}

/** The fake, empty: through the same envelope as the real thing. */
function fakeAnki(): Client {
    resetWorld();
    return client(
        (action, params) =>
            Promise.resolve(anki("", { action, params }) as Reply),
        (method, params) =>
            Promise.resolve(fromRpc(anki("/api/v1", { method, params }))),
    );
}

/** A scenario that the fake must agree with real Anki on. */
export function scenario(title: string, run: (anki: Client) => Promise<void>) {
    describe(title, () => {
        it("real Anki", () => run(realAnki()));
        it("fake", () => run(fakeAnki()));
    });
}

/** Only real Anki: the fake simplifies this on purpose (`why`). */
export function realOnly(
    title: string,
    why: string,
    run: (anki: Client) => Promise<void>,
) {
    describe(title, () => {
        it(`real Anki (the fake isn't run: ${why})`, () => run(realAnki()));
    });
}

// ---- Fixtures --------------------------------------------------------------

/**
 * Names and IDs that no other scenario uses: real Anki keeps one collection for
 * the whole run, and files take turns in it. Random start: each file counts
 * afresh.
 */
let counter = Math.floor(Math.random() * 1e9);
export const next = () => ++counter;

export interface Deck {
    name: string;
    id: number;
}

export async function makeDeck(anki: Client): Promise<Deck> {
    const name = `Contract deck ${next()}`;
    return { name, id: await anki.call<number>("createDeck", { deck: name }) };
}

/** A note type like the script's stub, with its fields. */
export async function makeModel(anki: Client): Promise<Deck> {
    const name = `Contract type ${next()}`;
    const { id } = await anki.call<{ id: number }>("createModel", {
        modelName: name,
        inOrderFields: STUB_TYPE_FIELDS,
        cardTemplates: [
            { Name: "Card 1", Front: "{{Name}}", Back: "{{FrontSide}}" },
        ],
    });
    return { name, id };
}

export interface Card {
    /** The ID in ReviewId and ReviewableId. */
    n: number;
    note: number;
    card: number;
}

/** A new stub-like card in a new deck and note type. */
export async function makeCard(
    anki: Client,
    deck: Deck,
    model: Deck,
): Promise<Card> {
    const n = next();
    const note = await anki.call<number>("addNote", {
        note: {
            deckName: deck.name,
            modelName: model.name,
            fields: {
                ReviewId: String(n),
                ReviewableType: "GrammarPoint",
                ReviewableId: String(n),
                Name: `item ${n}`,
                Link: "",
                BridgeState: JSON.stringify({ times_studied: 1, misses: 0 }),
            },
        },
    });
    const [card] = await anki.call<number[]>("findCards", {
        query: `ReviewId:${n}`,
    });
    if (card === undefined) throw new Error(`no card for ReviewId ${n}`);
    return { n, note, card };
}

/** A new card in a new deck and note type of their own. */
export async function newCard(anki: Client): Promise<Card> {
    return makeCard(anki, await makeDeck(anki), await makeModel(anki));
}

/** A review card, due `days` from today. */
export async function reviewCard(anki: Client, days: number): Promise<Card> {
    const card = await newCard(anki);
    await anki.call("setDueDate", { cards: [card.card], days: String(days) });
    return card;
}

/** How cards.get reports a card's scheduling. */
export interface Scheduling {
    type: string;
    intervalDays?: number;
    due?: { kind: string; day?: number; at?: string };
    repetitions?: number;
    lapses?: number;
    sm2EasePermille?: number;
    fsrsMemory?: unknown;
}

export async function scheduling(
    anki: Client,
    card: number,
): Promise<Scheduling> {
    const record = await anki.rpc<{ scheduling: Scheduling }>("cards.get", {
        id: String(card),
    });
    return record.scheduling;
}

/** Anki's day number today, from a card due in 0 days. */
export async function today(anki: Client): Promise<number> {
    const { card } = await reviewCard(anki, 0);
    const { due } = await scheduling(anki, card);
    if (due?.day === undefined) throw new Error("a review card has no due day");
    return due.day;
}
