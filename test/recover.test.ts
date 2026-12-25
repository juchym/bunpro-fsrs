/** Settings → Log's Recover: answers ignored as their switch was off still reach Anki. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
    answeredElsewhere,
    countsJson,
    D,
    DAY0,
    H,
    resetOnBunpro,
    resetWorld,
    review,
    setup,
    stub,
    world,
} from "./fakes/world";
import { load } from "./load";

// The real notices: the log entries are what is recovered from.
vi.unmock("@/ui/notice");

const NOW = new Date(2026, 11, 13, 10, 0).getTime();
/** A session later than any hour's: the one Bunpro calls the last. */
const LATEST = Number.MAX_SAFE_INTEGER;

let t: Awaited<ReturnType<typeof load>>;
let recover: (id: number) => Promise<void>;

/** A page load: the script's modules afresh. */
async function page() {
    const loaded = await load();
    return { ...loaded, ...(await import("@/bridge/recover")) };
}

beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    vi.spyOn(console, "info").mockImplementation(() => {});
    resetWorld();
    const loaded = await page();
    t = loaded;
    recover = loaded.recover;
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

const answers = () => world().anki.filter((a) => a.startsWith("answer"));
/** The Log, oldest first. */
const log = async () =>
    (await t.loadNotifications("", Infinity)).entries.reverse();
const texts = async () => (await log()).map((e) => e.text);
const buttons = async () => (await log()).filter((e) => e.recover);

/** Why each answer was sent, as the Log says it. */
const reasonsSent = async () =>
    (await texts()).flatMap((text) => {
        const [, reason] = / sent to Anki → .*?Reason: (.*)$/.exec(text) ?? [];
        return reason ? [reason] : [];
    });

/** The id of the `n`th entry with a button. */
async function button(n = 0): Promise<number> {
    const entry = (await buttons())[n];
    if (!entry)
        throw new Error(`no button ${n}: ${(await texts()).join(" | ")}`);
    return entry.id;
}

const off = (...keys: (keyof ReturnType<typeof t.loadExperiments>)[]) =>
    t.saveExperiments({
        ...t.loadExperiments(),
        ...Object.fromEntries(keys.map((key) => [key, false])),
    });

/** Bunpro counts `studied` answers and `misses` misses; the stub has 10/1. */
const elsewhere = (studied: number, misses: number) =>
    setup([
        {
            gp: 20,
            studied,
            acc: Math.floor(100 * (1 - misses / studied)),
            counts: "10/1",
            due: DAY0 + 3,
            next: NOW + 3 * D,
        },
    ]);

/** One miss from the older answers, ignored: its button. */
async function ignoredMiss() {
    elsewhere(11, 2);
    off("older");
    await t.full();
    return await button();
}

/** Two misses still in wrap-up, ignored: their button. */
async function ignoredWrapup() {
    setup([{ gp: 20, misses: 2, updated: NOW, due: DAY0 + 3, next: NOW - H }]);
    off("wrapups");
    await t.full();
    expect(answers()).toEqual([]);
    return await button();
}

describe("answers ignored as their switch was off", () => {
    it.each([
        {
            name: "the last session",
            key: "lastSession" as const,
            studied: 11,
            misses: 2,
            history: () => answeredElsewhere(20, 30, false),
            sent: [1, 3],
            reasons: [
                "Missed on another device in the last session; exact time unknown, recovered from the Log.",
                "passed its wrap-up on another device in the last session; exact time unknown, recovered from the Log.",
            ],
        },
        {
            name: "the older reviews",
            key: "older" as const,
            studied: 12,
            misses: 2,
            history: () => {},
            sent: [1, 3],
            reasons: Array<string>(2).fill(
                "2 reviews on another device, older than 24 hours (1 Correct, 1 Missed), sent as one; times and order unknown, recovered from the Log.",
            ),
        },
    ])(
        "sends what $name gave, in order, once",
        async ({ key, studied, misses, history, sent, reasons }) => {
            elsewhere(studied, misses);
            history();
            off(key);
            await t.full();
            expect(answers()).toEqual([]);
            expect(await buttons()).toHaveLength(1);

            await recover(await button());

            expect(answers()).toEqual(sent.map((g) => `answer 2000 ${g}`));
            expect(stub(20).counts).toBe(countsJson(`${studied}/${misses}`));
            expect(await buttons()).toEqual([]);
            expect(await reasonsSent()).toEqual(reasons);
            expect(await t.loadAnswers()).toEqual([]);
            await t.full();
            expect(answers()).toHaveLength(sent.length);
            expect(await buttons()).toEqual([]);
        },
    );

    it("works from a button on what only the last 24 hours list, beside a source that was sent", async () => {
        elsewhere(12, 2);
        answeredElsewhere(20, 2, false);
        answeredElsewhere(20, 1, true, LATEST);
        off("last24h");
        await t.full();
        expect(answers()).toEqual(["answer 2000 3"]);
        expect((await buttons()).map((e) => e.recover)).toMatchObject([
            { kind: "found", source: "last24h" },
        ]);

        await recover(await button());

        expect(answers()).toEqual([
            "answer 2000 3",
            "answer 2000 1",
            "answer 2000 3",
        ]);
        expect(stub(20).counts).toBe(countsJson("12/2"));
    });

    it.each([
        ["listed order", [0, 0, 0]],
        ["reverse order", [2, 1, 0]],
    ])(
        "gives each source ignored in one find its own button: %s",
        async (_, picks) => {
            elsewhere(14, 2);
            answeredElsewhere(20, 3, true);
            answeredElsewhere(20, 2, false);
            answeredElsewhere(20, 1, true, LATEST);
            off("lastSession", "last24h", "older");
            await t.full();
            expect(await buttons()).toHaveLength(3);

            for (const pick of picks) await recover(await button(pick));

            expect(await buttons()).toEqual([]);
            expect(answers().sort()).toEqual([
                "answer 2000 1",
                "answer 2000 3",
                "answer 2000 3",
                "answer 2000 3",
                "answer 2000 3",
            ]);
            expect(stub(20).counts).toBe(countsJson("14/2"));
        },
    );

    it("recovers a reset item's, whatever was left open before the reset", async () => {
        elsewhere(11, 1);
        world().reviewLog.push({ cardId: 2000, id: NOW - 2 * D, ease: 1 });
        resetOnBunpro(20, NOW - D);
        Object.assign(review(20), { studied: 1, acc: 0 });
        answeredElsewhere(20, 1, false);
        off("lastSession", "last24h");
        await t.full();
        expect(answers()).toEqual([]);

        await recover(await button());

        expect(answers()).toEqual(["answer 2000 1", "answer 2000 3"]);
    });

    it("doesn't send an Again Anki already has", async () => {
        const id = await ignoredMiss();
        world().reviewLog.push({ cardId: 2000, id: NOW - 100, ease: 1 });

        await recover(id);

        expect(answers()).toEqual(["answer 2000 3"]);
    });

    it("says it changed if Anki has all of it", async () => {
        await ignoredMiss();
        const data = (await log()).find((e) => e.recover)?.recover;
        if (data?.kind !== "found") throw new Error("no found button");
        t.addNotification("ok", "Only an Again", {
            recover: { ...data, part: { ...data.part, grades: [1] } },
        });
        world().reviewLog.push({ cardId: 2000, id: NOW - 100, ease: 1 });

        await recover(await button(1));

        expect(answers()).toEqual([]);
        expect(await buttons()).toHaveLength(1);
        expect((await texts()).at(-1)).toBe(
            "gp20: not recovered. Reason: this item has changed since.",
        );
    });
});

describe("since the answers were ignored", () => {
    const changed = "gp20: not recovered. Reason: this item has changed since.";

    it.each([
        ["Bunpro counted an answer", () => (review(20).studied += 1), changed],
        ["Bunpro counted a miss", () => (review(20).acc = 50), changed],
        [
            "the stub's answers changed",
            () => (stub(20).counts = countsJson("12/2")),
            changed,
        ],
        [
            "the stub's misses changed",
            () => (stub(20).counts = countsJson("11/1")),
            changed,
        ],
        ["the stub lost its counts", () => (stub(20).counts = ""), changed],
        ["Bunpro gave a new review", () => (review(20).id = 999), changed],
        [
            "the stub followed a new review",
            () => (review(20).id = stub(20).reviewId = 999),
            changed,
        ],
        [
            "the stub was linked to another review",
            () => (stub(20).reviewId = 999),
            changed,
        ],
        ["it left the reviews", () => (review(20).removed = true), changed],
        ["it is mid-wrap-up", () => (review(20).misses = 1), changed],
        [
            "it was unbridged",
            () => {
                world().stubs.clear();
            },
            "gp20: not recovered. Reason: it isn't bridged any more.",
        ],
    ])("sends nothing once %s", async (_, change, told) => {
        const id = await ignoredMiss();
        change();

        await recover(id);

        expect(answers()).toEqual([]);
        expect(await t.loadAnswers()).toEqual([]);
        expect(await buttons()).toEqual([]);
        expect((await log()).at(-1)).toMatchObject({
            kind: "warn",
            text: told,
        });
    });

    it("sends nothing after an answer given here", async () => {
        const id = await ignoredMiss();
        t.forwardAnswer({ reviewId: 200, correct: true, at: NOW, token: "t" });
        await t.settled();

        await recover(id);

        expect(answers()).toEqual(["answer 2000 3"]);
        expect(await texts()).toContain(changed);
    });
});

describe.each([
    ["found answers", ignoredMiss],
    ["wrap-up misses", ignoredWrapup],
])("ignored %s", (_, ignore) => {
    it.each([
        ["suspended", -1],
        ["buried", -2],
    ])("wait while the stub is %s", async (state, queue) => {
        const id = await ignore();
        const before = stub(20).queue;
        stub(20).queue = queue;

        await recover(id);

        expect(answers()).toEqual([]);
        expect(await t.loadAnswers()).toEqual([]);
        expect(await buttons()).toHaveLength(1);
        expect((await texts()).at(-1)).toBe(
            `gp20: not recovered. Reason: its card is ${state} in Anki; unsuspend or unbury it, then try again.`,
        );
        stub(20).queue = before;
        await recover(id);
        expect(answers()).toHaveLength(2);
        expect(await buttons()).toEqual([]);
    });

    it("wait while an earlier answer of the review does", async () => {
        const id = await ignore();
        world().refuse.add(2000);
        await t.saveAnswer({ reviewId: 200, grade: 3, at: NOW - D });

        await recover(id);

        expect((await t.loadAnswers()).map((a) => a.grade)).toEqual([3]);
        expect(await buttons()).toHaveLength(1);
        expect((await texts()).at(-1)).toBe(
            "gp20: not recovered. Reason: an earlier answer is still waiting for Anki; try again once it's sent.",
        );
    });

    it("are given up once the card is new in Anki, suspended or not", async () => {
        const id = await ignore();
        Object.assign(stub(20), { cardType: 0, queue: -1 });

        await recover(id);

        expect(answers()).toEqual([]);
        expect(await t.loadAnswers()).toEqual([]);
        expect(await buttons()).toEqual([]);
        expect((await texts()).at(-1)).toBe(
            "gp20: not recovered. Reason: it's new in Anki.",
        );
    });
});

describe("two sources ignored in one find", () => {
    it("keeps the second button while Anki refuses the first's answers", async () => {
        elsewhere(12, 2);
        answeredElsewhere(20, 1, true);
        off("lastSession", "last24h", "older");
        await t.full();
        world().refuse.add(2000);
        await recover(await button());
        const second = await button();

        await recover(second);

        expect(await buttons()).toHaveLength(1);
        expect((await texts()).at(-1)).toMatch(
            /^gp20: not recovered\. Reason: an earlier answer /,
        );
        world().refuse.clear();
        await recover(second);
        expect(await buttons()).toEqual([]);
        expect(answers()).toHaveLength(3);
        expect(await t.loadAnswers()).toEqual([]);
    });
});

describe("kept for later", () => {
    it.each([
        [
            "not linked",
            () => world().gm.set("ankiLink", null),
            "gp20: not recovered. Reason: not linked to Anki.",
        ],
        [
            "a newer script's stub",
            () => (stub(20).counts = '{"v":2}'),
            "gp20: not recovered. Reason: its stub was written by a newer version of this script; update the script.",
        ],
        [
            "scheduled by Bunpro's FSRS",
            () => (review(20).fsrs = true),
            "gp20: not recovered. Reason: Bunpro schedules it with FSRS now; unbridge it from its page.",
        ],
    ])("when %s: a warning, and the button stays", async (_, change, told) => {
        const id = await ignoredMiss();
        change();

        await recover(id);

        expect(answers()).toEqual([]);
        expect(await buttons()).toHaveLength(1);
        expect((await log()).at(-1)).toMatchObject({
            kind: "warn",
            text: told,
        });
    });

    it("when another account is signed in: a warning, and the button stays", async () => {
        const id = await ignoredMiss();
        world().userId = 2;

        // Reloaded, as the account is read once a page load.
        await (await page()).recover(id);

        expect(answers()).toEqual([]);
        expect(await buttons()).toHaveLength(1);
        expect((await texts()).at(-1)).toMatch(
            /^gp20: not recovered\. Reason: You're signed in to Bunpro as /,
        );
    });

    it.each([
        [
            "Bunpro",
            (): void => {
                world().failPaths.set("/reviews/hydrate_reviewables", 500);
            },
            (): void => {
                world().failPaths.clear();
            },
        ],
        [
            "Anki",
            (): void => {
                world().ankiDown = true;
            },
            (): void => {
                world().ankiDown = false;
            },
        ],
    ])("when %s can't be reached, and works later", async (_, fail, mend) => {
        const id = await ignoredMiss();
        fail();

        await recover(id);

        expect(await buttons()).toHaveLength(1);
        expect((await log()).at(-1)?.kind).toBe("error");
        expect((await texts()).at(-1)).toMatch(
            /^gp20: not recovered\. Reason: ./,
        );
        mend();
        await recover(id);
        expect(answers()).toEqual(["answer 2000 1", "answer 2000 3"]);
        expect(await buttons()).toEqual([]);
    });
});

describe("recovering", () => {
    it("isn't held up by another item's waiting answer", async () => {
        const id = await ignoredMiss();
        const [first, bridged] = [review(20), stub(20)];
        // Clears the world: the first item is put back beside it.
        setup([{ gp: 21, next: NOW + D }]);
        world().reviews.set(20, first);
        world().stubs.set(2000, bridged);
        world().refuse.add(2100);
        await t.saveAnswer({ reviewId: 210, grade: 3, at: NOW });

        await recover(id);

        expect(answers()).toEqual(["answer 2000 1", "answer 2000 3"]);
        expect((await t.loadAnswers()).map((a) => a.reviewId)).toEqual([210]);
    });

    it("sends once for two clicks", async () => {
        const id = await ignoredMiss();

        await Promise.all([recover(id), recover(id)]);
        await recover(id);

        expect(answers()).toEqual(["answer 2000 1", "answer 2000 3"]);
        expect((await texts()).filter((x) => /not recovered/.test(x))).toEqual(
            [],
        );
    });

    it("sends once for two tabs", async () => {
        const id = await ignoredMiss();
        const other = await page();

        await Promise.all([recover(id), other.recover(id)]);

        expect(answers()).toEqual(["answer 2000 1", "answer 2000 3"]);
        expect((await texts()).filter((x) => /not recovered/.test(x))).toEqual(
            [],
        );
    });

    it("leaves the answers waiting, without the button, if Anki stops taking them", async () => {
        const id = await ignoredMiss();
        world().before.answerCards = () => {
            throw new Error("closing");
        };

        await recover(id);

        expect(await t.loadAnswers()).toHaveLength(2);
        expect(await buttons()).toEqual([]);
        delete world().before.answerCards;
        await t.settled();
        expect(answers()).toEqual(["answer 2000 1", "answer 2000 3"]);
    });

    it("keeps the entries logged meanwhile", async () => {
        const id = await ignoredMiss();
        world().onHydrate = () => t.addNotification("warn", "Meanwhile");

        await recover(id);

        expect(await texts()).toContain("Meanwhile");
        expect(await buttons()).toEqual([]);
    });
});

describe("misses still in wrap-up, ignored", () => {
    it("sends an Again for each, and tells a later miss again", async () => {
        await recover(await ignoredWrapup());

        expect(answers()).toEqual(["answer 2000 1", "answer 2000 1"]);
        expect(await buttons()).toEqual([]);
        expect(await reasonsSent()).toEqual(
            Array(2).fill(
                "Missed on another device, still in wrap-up; exact time unknown, recovered from the Log.",
            ),
        );
        review(20).misses = 3;
        await t.full();
        expect((await texts()).at(-1)).toMatch(
            /^gp20: 1 answer not sent to Anki \(Again\)\. Reason: "Recover answers from unfinished wrap-ups/,
        );
    });

    it.each([
        ["the wrap-up was passed", () => (review(20).misses = 0)],
        [
            "Anki has them",
            () => {
                for (const id of [NOW - 2, NOW - 1])
                    world().reviewLog.push({ cardId: 2000, id, ease: 1 });
            },
        ],
    ])("says it changed once %s", async (_, change) => {
        const id = await ignoredWrapup();
        change();

        await recover(id);

        expect(answers()).toEqual([]);
        expect(await buttons()).toEqual([]);
        expect((await texts()).at(-1)).toBe(
            "gp20: not recovered. Reason: this item has changed since.",
        );
    });
});

describe("the button's log entry", () => {
    it("is logged by a quiet sync, which logs nothing else", async () => {
        await ignoredMiss();

        expect(await texts()).toEqual([
            expect.stringMatching(/^gp20: 2 answers not sent to Anki /),
        ]);
    });

    it("is logged once by a sync that shows its notices", async () => {
        elsewhere(11, 2);
        off("older");

        await t.syncDue({ manual: true });

        expect(
            (await texts()).filter((x) => x.includes("not sent")),
        ).toHaveLength(1);
        expect(await buttons()).toHaveLength(1);
    });

    it("loses only its button, leaving what was read and the other entries", async () => {
        t.addNotification("warn", "Before");
        const id = await ignoredMiss();
        t.markNotificationsRead((await log()).at(-1)?.id ?? 0);
        t.addNotification("warn", "After");
        const before = await log();

        await t.removeRecover(id);

        expect(await log()).toEqual(
            before.map(({ recover: _, ...entry }) => entry),
        );
        expect(await t.unreadCounts()).toEqual({ errors: 0, warnings: 1 });
    });

    it("loads beside entries stored without one", async () => {
        const old = { id: 1, at: NOW, kind: "ok", text: "Old" };
        world().gm.set("notifications", [old]);

        expect(await log()).toEqual([old]);
    });

    it("is skipped with a broken one, like any broken entry", async () => {
        const old = { id: 1, at: NOW, kind: "ok", text: "Old" };
        const broken = { ...old, id: 2, recover: { kind: "found" } };
        world().gm.set("notifications", [old, broken]);

        expect(await log()).toEqual([old]);
    });

    it("stays gone when another tab logs while it is taken off", async () => {
        const id = await ignoredMiss();
        const other = await page();

        const removed = t.removeRecover(id);
        other.addNotification("warn", "Meanwhile");
        await removed;

        expect(await buttons()).toEqual([]);
        expect((await texts()).at(-1)).toBe("Meanwhile");
        expect(await t.loadRecover(id)).toBeUndefined();
    });
});
