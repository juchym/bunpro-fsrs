import { expect } from "vitest";

import { newCard, next, reviewCard, scenario, scheduling } from "./backend";

scenario("requestPermission grants without an API key", async (anki) => {
    expect(await anki.call("requestPermission")).toMatchObject({
        permission: "granted",
        requireApikey: false,
    });
});

scenario("requestPermission names the API version", async (anki) => {
    expect(await anki.call("requestPermission")).toMatchObject({
        version: 6,
    });
});

scenario("collection.get names the scheduler", async (anki) => {
    const { scheduler } = await anki.rpc<{ scheduler: string }>(
        "collection.get",
    );
    expect(["sm2", "fsrs"]).toContain(scheduler);
});

scenario(
    "statistics.getToday gives today's date and when the next day starts",
    async (anki) => {
        const { day, nextDayAt } = await anki.rpc<{
            day: string;
            nextDayAt: string;
        }>("statistics.getToday");
        const at = Date.parse(nextDayAt);
        expect(at).toBeGreaterThan(Date.now());
        // An hour's slack for daylight saving.
        expect(at).toBeLessThanOrEqual(Date.now() + 25 * 3600e3);
        // Today began a day before the next day starts.
        const start = new Date(at - 24 * 3600e3);
        const pad = (x: number) => String(x).padStart(2, "0");
        expect(day).toBe(
            `${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}`,
        );
    },
);

scenario("cards.get gives a review card's scheduling", async (anki) => {
    const { card } = await reviewCard(anki, 5);
    const s = await scheduling(anki, card);
    expect(s).toMatchObject({
        type: "review",
        due: { kind: "day" },
        fsrsMemory: null,
    });
    expect(typeof s.due?.day).toBe("number");
    expect(typeof s.intervalDays).toBe("number");
    expect(typeof s.repetitions).toBe("number");
    expect(typeof s.lapses).toBe("number");
    expect(typeof s.sm2EasePermille).toBe("number");
});

scenario(
    "cards.get gives a new card the type new and a position",
    async (anki) => {
        const { card } = await newCard(anki);
        expect(await scheduling(anki, card)).toMatchObject({
            type: "new",
            due: { kind: "position" },
        });
    },
);

scenario("cards.get and unknown methods fail with a message", async (anki) => {
    expect(await anki.rpcError("cards.get", { id: String(next()) })).toEqual(
        expect.any(String),
    );
    expect(await anki.rpcError("noSuch.method")).toEqual(expect.any(String));
});
