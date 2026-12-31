import { expect } from "vitest";

import {
    type Client,
    makeCard,
    makeDeck,
    makeModel,
    newCard,
    next,
    realOnly,
    reviewCard,
    scenario,
    scheduling,
    today,
} from "./backend";

interface CardInfo {
    queue: number;
    type: number;
    interval: number;
    reps: number;
    lapses: number;
    factor: number;
}

const DAY = 86400e3;

/** A review card due today, and syncing's query for its note type's due cards. */
async function dueQuery(anki: Client) {
    const model = await makeModel(anki);
    const { card } = await makeCard(anki, await makeDeck(anki), model);
    await anki.call("setDueDate", { cards: [card], days: "0" });
    return { card, query: `mid:${model.id} is:due` };
}

scenario(
    "setDueDate makes a review card due that many days from today",
    async (anki) => {
        const { card } = await newCard(anki);
        expect(
            await anki.call("setDueDate", { cards: [card], days: "3" }),
        ).toBe(true);
        const [info] = await anki.call<CardInfo[]>("cardsInfo", {
            cards: [card],
        });
        expect(info).toMatchObject({ queue: 2, type: 2 });
        const s = await scheduling(anki, card);
        expect(s).toMatchObject({ type: "review", due: { kind: "day" } });
        expect(s.due?.day).toBe((await today(anki)) + 3);
    },
);

scenario(
    "prop:due=0 finds a card whose due day is today's number",
    async (anki) => {
        // How src/anki/stubs.ts finds today's day number.
        await reviewCard(anki, 0);
        const [card] = await anki.call<number[]>("findCards", {
            query: "is:review -is:learn prop:due=0",
        });
        expect(card).toEqual(expect.any(Number));
        const s = await scheduling(anki, card ?? 0);
        expect(s.due).toMatchObject({ kind: "day", day: await today(anki) });
    },
);

scenario(
    "statistics.getToday's dayNumber is today's day number",
    async (anki) => {
        const { dayNumber } = await anki.rpc<{ dayNumber?: number }>(
            "statistics.getToday",
        );
        expect(dayNumber).toBe(await today(anki));
    },
);

scenario(
    "prop:due=N finds the review card due N days from today",
    async (anki) => {
        const { card } = await reviewCard(anki, 2);
        const found = await anki.call<number[]>("findCards", {
            query: "is:review -is:learn prop:due=2",
        });
        expect(found).toContain(card);
        const other = await anki.call<number[]>("findCards", {
            query: "is:review -is:learn prop:due=1",
        });
        expect(other).not.toContain(card);
    },
);

scenario(
    "setSpecificValueOfCard needs warning_check, then the interval reads back",
    async (anki) => {
        const { card } = await reviewCard(anki, 3);
        const keys = ["ivl", "factor", "reps", "lapses"];
        const params = { card, keys, newValues: [30, 2500, 7, 2] };
        expect(await anki.call("setSpecificValueOfCard", params)).toBe(false);
        const replies = await anki.call<boolean[]>("setSpecificValueOfCard", {
            ...params,
            warning_check: true,
        });
        expect(replies.length).toBeGreaterThan(0);
        expect(replies.every((reply) => reply)).toBe(true);
        const [info] = await anki.call<CardInfo[]>("cardsInfo", {
            cards: [card],
        });
        expect(info?.interval).toBe(30);
        expect((await scheduling(anki, card)).intervalDays).toBe(30);
    },
);

scenario(
    "setSpecificValueOfCard gives one true for all its keys",
    async (anki) => {
        const { card } = await reviewCard(anki, 3);
        expect(
            await anki.call("setSpecificValueOfCard", {
                card,
                keys: ["ivl", "factor", "reps", "lapses"],
                newValues: [30, 2500, 7, 2],
                warning_check: true,
            }),
        ).toEqual([true]);
    },
);

scenario(
    "setSpecificValueOfCard's reps, lapses and factor read back",
    async (anki) => {
        const { card } = await reviewCard(anki, 3);
        await anki.call("setSpecificValueOfCard", {
            card,
            keys: ["ivl", "factor", "reps", "lapses"],
            newValues: [30, 2400, 7, 2],
            warning_check: true,
        });
        const [info] = await anki.call<CardInfo[]>("cardsInfo", {
            cards: [card],
        });
        expect(info).toMatchObject({ factor: 2400, reps: 7, lapses: 2 });
        expect(await scheduling(anki, card)).toMatchObject({
            repetitions: 7,
            lapses: 2,
            sm2EasePermille: 2400,
        });
    },
);

scenario(
    "answerCards Good reschedules a due review card later",
    async (anki) => {
        const { card, query } = await dueQuery(anki);
        expect(
            await anki.call("answerCards", {
                answers: [{ cardId: card, ease: 3 }],
            }),
        ).toEqual([true]);
        const s = await scheduling(anki, card);
        expect(s).toMatchObject({ type: "review", due: { kind: "day" } });
        expect(s.due?.day).toBeGreaterThan(await today(anki));
        const due = await anki.call<number[]>("findCards", { query });
        expect(due).not.toContain(card);
    },
);

scenario(
    "answerCards Again puts a review card into relearning, due soon",
    async (anki) => {
        const { card } = await reviewCard(anki, 0);
        expect(
            await anki.call("answerCards", {
                answers: [{ cardId: card, ease: 1 }],
            }),
        ).toEqual([true]);
        const s = await scheduling(anki, card);
        expect(s).toMatchObject({
            type: "relearning",
            due: { kind: "timestamp" },
        });
        const wait = Date.parse(s.due?.at ?? "") - Date.now();
        expect(wait).toBeGreaterThan(0);
        expect(wait).toBeLessThan(DAY);
    },
);

scenario("cardsInfo gives a relearning card type 3", async (anki) => {
    const { card } = await reviewCard(anki, 0);
    await anki.call("answerCards", {
        answers: [{ cardId: card, ease: 1 }],
    });
    const [info] = await anki.call<CardInfo[]>("cardsInfo", {
        cards: [card],
    });
    expect(info).toMatchObject({ queue: 1, type: 3 });
});

scenario("setDueDate of an unknown card gives true", async (anki) => {
    expect(await anki.call("setDueDate", { cards: [next()], days: "1" })).toBe(
        true,
    );
});

scenario("answerCards of an unknown card gives false", async (anki) => {
    expect(
        await anki.call("answerCards", {
            answers: [{ cardId: next(), ease: 3 }],
        }),
    ).toEqual([false]);
});

realOnly(
    "is:due lists a card due today until it is answered, and not a suspended one",
    "the fake's due state is a flag it sets itself, and it has no suspend",
    async (anki) => {
        const { card, query } = await dueQuery(anki);
        expect(await anki.call<number[]>("findCards", { query })).toContain(
            card,
        );
        expect(await anki.call("suspend", { cards: [card] })).toBe(true);
        expect(await anki.call<number[]>("findCards", { query })).not.toContain(
            card,
        );
        expect(
            await anki.call("answerCards", {
                answers: [{ cardId: card, ease: 3 }],
            }),
        ).toEqual([false]);
    },
);

scenario(
    "getReviewsOfCards lists a row per answer taken, its ID the time Anki took it",
    async (anki) => {
        const { card } = await reviewCard(anki, 0);
        const before = Date.now();
        await anki.call("answerCards", {
            answers: [{ cardId: card, ease: 1 }],
        });
        await anki.call("answerCards", {
            answers: [{ cardId: card, ease: 3 }],
        });
        const after = Date.now();
        const reviews = await anki.call<
            Record<string, { id: number; ease: number }[]>
        >("getReviewsOfCards", { cards: [card] });
        // Anki also logs how the card got its due date (ease 0, maybe in the
        // same millisecond): the rows since `before` that are answers.
        const rows = (reviews[card] ?? []).filter(
            (row) => row.id >= before && row.ease > 0,
        );
        expect(rows.map((row) => row.ease)).toEqual([1, 3]);
        // A row in the same millisecond as an earlier one gets the next ID,
        // so an ID may run ahead of the clock by at most the card's rows.
        const slack = (reviews[card] ?? []).length;
        for (const { id } of rows)
            expect(id).toBeLessThanOrEqual(after + slack);
        expect(rows[1]?.id).toBeGreaterThan(rows[0]?.id ?? Infinity);
    },
);

scenario("getReviewsOfCards of an unknown card gives no rows", async (anki) => {
    const card = next();
    expect(await anki.call("getReviewsOfCards", { cards: [card] })).toEqual({
        [card]: [],
    });
});

scenario(
    "forgetCards makes a card new: found by is:new, not is:due; setDueDate undoes it",
    async (anki) => {
        const { card } = await reviewCard(anki, 0);
        const find = (query: string) =>
            anki.call<number[]>("findCards", { query });
        const info = async () =>
            (await anki.call<CardInfo[]>("cardsInfo", { cards: [card] }))[0];

        await anki.call("forgetCards", { cards: [card] });
        expect(await find("is:new")).toContain(card);
        expect(await find("is:due")).not.toContain(card);
        expect(await find("(is:due OR is:new)")).toContain(card);
        expect(await info()).toMatchObject({ queue: 0, type: 0 });

        // A date given by hand makes it a review card again, not new.
        await anki.call("setDueDate", { cards: [card], days: "3" });
        expect(await find("is:new")).not.toContain(card);
        expect(await info()).toMatchObject({ queue: 2, type: 2 });
    },
);

scenario(
    "a card has no review-log rows until setDueDate, and keeps them after forgetCards",
    async (anki) => {
        const { card } = await newCard(anki);
        const rows = async () =>
            (
                await anki.call<Record<string, { ease: number }[]>>(
                    "getReviewsOfCards",
                    { cards: [card] },
                )
            )[String(card)] ?? [];
        expect(await rows()).toEqual([]);
        await anki.call("setDueDate", { cards: [card], days: "3" });
        expect((await rows()).map((r) => r.ease)).toEqual([0]);
        await anki.call("forgetCards", { cards: [card] });
        expect((await rows()).length).toBeGreaterThanOrEqual(1);
    },
);

scenario(
    "setDueDate with a range gives each review card a day in it",
    async (anki) => {
        const cards: number[] = [];
        for (let i = 0; i < 6; i++) cards.push((await newCard(anki)).card);
        expect(await anki.call("setDueDate", { cards, days: "3-5" })).toBe(
            true,
        );
        const from = await today(anki);
        for (const card of cards) {
            const s = await scheduling(anki, card);
            expect(s).toMatchObject({ type: "review", due: { kind: "day" } });
            expect([from + 3, from + 4, from + 5]).toContain(s.due?.day);
        }
    },
);

scenario("setDueDate refuses days in another form", async (anki) => {
    const { card } = await newCard(anki);
    for (const days of ["3 to 5", "-3", "3-"])
        await expect(
            anki.call("setDueDate", { cards: [card], days }),
        ).rejects.toThrow();
});
