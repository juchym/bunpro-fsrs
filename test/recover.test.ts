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
const log = () => t.notificationLog.load();
const texts = () => log().map((e) => e.text);
const buttons = () => log().filter((e) => e.recover);

/** The id of the `n`th entry with a button. */
function button(n = 0): number {
    const entry = buttons()[n];
    if (!entry) throw new Error(`no button ${n}: ${texts().join(" | ")}`);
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
    return button();
}

/** Two misses still in wrap-up, ignored: their button. */
async function ignoredWrapup() {
    setup([{ gp: 20, misses: 2, updated: NOW, due: DAY0 + 3, next: NOW - H }]);
    off("wrapups");
    await t.full();
    expect(answers()).toEqual([]);
    return button();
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
        },
        {
            name: "the older reviews",
            key: "older" as const,
            studied: 12,
            misses: 2,
            history: () => {},
            sent: [1, 3],
        },
    ])(
        "sends what $name gave, in order, once",
        async ({ key, studied, misses, history, sent }) => {
            elsewhere(studied, misses);
            history();
            off(key);
            await t.full();
            expect(answers()).toEqual([]);
            expect(buttons()).toHaveLength(1);

            await recover(button());

            expect(answers()).toEqual(sent.map((g) => `answer 2000 ${g}`));
            expect(stub(20).counts).toBe(countsJson(`${studied}/${misses}`));
            expect(buttons()).toEqual([]);
            expect(texts()).toContainEqual(
                expect.stringMatching(
                    /^gp20: Recovered .*Sent 2 answers not yet in Anki \(Again, Good\)\.$/,
                ),
            );
            expect(await t.loadAnswers()).toEqual([]);
            await t.full();
            expect(answers()).toHaveLength(sent.length);
            expect(buttons()).toEqual([]);
        },
    );

    it("works from a button on what only the last 24 hours list, beside a source that was sent", async () => {
        elsewhere(12, 2);
        answeredElsewhere(20, 2, false);
        answeredElsewhere(20, 1, true, LATEST);
        off("last24h");
        await t.full();
        expect(answers()).toEqual(["answer 2000 3"]);
        expect(buttons().map((e) => e.recover)).toMatchObject([
            { kind: "found", source: "last24h" },
        ]);

        await recover(button());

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
            expect(buttons()).toHaveLength(3);

            for (const pick of picks) await recover(button(pick));

            expect(buttons()).toEqual([]);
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

        await recover(button());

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
        const data = log().find((e) => e.recover)?.recover;
        if (data?.kind !== "found") throw new Error("no found button");
        t.addNotification("ok", "Only an Again", {
            ...data,
            part: { ...data.part, grades: [1] },
        });
        world().reviewLog.push({ cardId: 2000, id: NOW - 100, ease: 1 });

        await recover(button(1));

        expect(answers()).toEqual([]);
        expect(buttons()).toHaveLength(1);
        expect(texts().at(-1)).toBe(
            "gp20: not recovered, this item has changed since.",
        );
    });
});

describe("since the answers were ignored", () => {
    const changed = "gp20: not recovered, this item has changed since.";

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
            "gp20: not recovered, it isn't bridged any more.",
        ],
    ])("sends nothing once %s", async (_, change, told) => {
        const id = await ignoredMiss();
        change();

        await recover(id);

        expect(answers()).toEqual([]);
        expect(await t.loadAnswers()).toEqual([]);
        expect(buttons()).toEqual([]);
        expect(log().at(-1)).toMatchObject({ kind: "warn", text: told });
    });

    it("sends nothing after an answer given here", async () => {
        const id = await ignoredMiss();
        t.forwardAnswer({ reviewId: 200, correct: true, at: NOW, token: "t" });
        await t.settled();

        await recover(id);

        expect(answers()).toEqual(["answer 2000 3"]);
        expect(texts()).toContain(changed);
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
        expect(buttons()).toHaveLength(1);
        expect(texts().at(-1)).toBe(
            `gp20: not recovered, its stub is ${state} in Anki. Unsuspend or unbury it, then try again.`,
        );
        stub(20).queue = before;
        await recover(id);
        expect(answers()).toHaveLength(2);
        expect(buttons()).toEqual([]);
    });

    it("wait while an earlier answer of the review does", async () => {
        const id = await ignore();
        world().refuse.add(2000);
        await t.saveAnswer({ reviewId: 200, grade: 3, at: NOW - D });

        await recover(id);

        expect((await t.loadAnswers()).map((a) => a.grade)).toEqual([3]);
        expect(buttons()).toHaveLength(1);
        expect(texts().at(-1)).toBe(
            "gp20: not recovered yet, an earlier answer is still waiting for Anki. Try again once it's sent.",
        );
    });

    it("are given up once the card is new in Anki, suspended or not", async () => {
        const id = await ignore();
        Object.assign(stub(20), { cardType: 0, queue: -1 });

        await recover(id);

        expect(answers()).toEqual([]);
        expect(await t.loadAnswers()).toEqual([]);
        expect(buttons()).toEqual([]);
        expect(texts().at(-1)).toBe("gp20: not recovered, it's new in Anki.");
    });
});

describe("two sources ignored in one find", () => {
    it("keeps the second button while Anki refuses the first's answers", async () => {
        elsewhere(12, 2);
        answeredElsewhere(20, 1, true);
        off("lastSession", "last24h", "older");
        await t.full();
        world().refuse.add(2000);
        await recover(button());
        const second = button();

        await recover(second);

        expect(buttons()).toHaveLength(1);
        expect(texts().at(-1)).toMatch(/^gp20: not recovered yet, /);
        world().refuse.clear();
        await recover(second);
        expect(buttons()).toEqual([]);
        expect(answers()).toHaveLength(3);
        expect(await t.loadAnswers()).toEqual([]);
    });
});

describe("kept for later", () => {
    it.each([
        [
            "not linked",
            () => world().gm.set("ankiLink", null),
            "gp20: not recovered, not linked to Anki.",
        ],
        [
            "a newer script's stub",
            () => (stub(20).counts = '{"v":2}'),
            "gp20: not recovered, its bridge state was written by a newer version of this script. Update the script.",
        ],
        [
            "scheduled by Bunpro's FSRS",
            () => (review(20).fsrs = true),
            "Not recovered: gp20 (Bunpro schedules it with FSRS now; unbridge it from its page)",
        ],
    ])("when %s: a warning, and the button stays", async (_, change, told) => {
        const id = await ignoredMiss();
        change();

        await recover(id);

        expect(answers()).toEqual([]);
        expect(buttons()).toHaveLength(1);
        expect(log().at(-1)).toMatchObject({ kind: "warn", text: told });
    });

    it("when another account is signed in: a warning, and the button stays", async () => {
        const id = await ignoredMiss();
        world().userId = 2;

        // Reloaded, as the account is read once a page load.
        await (await page()).recover(id);

        expect(answers()).toEqual([]);
        expect(buttons()).toHaveLength(1);
        expect(texts().at(-1)).toMatch(
            /^gp20: not recovered\. You're signed in to Bunpro as /,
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

        expect(buttons()).toHaveLength(1);
        expect(log().at(-1)?.kind).toBe("error");
        expect(texts().at(-1)).toMatch(
            /^gp20: couldn't recover the answers: ./,
        );
        mend();
        await recover(id);
        expect(answers()).toEqual(["answer 2000 1", "answer 2000 3"]);
        expect(buttons()).toEqual([]);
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
        expect(texts().filter((x) => /not recovered|couldn't/.test(x))).toEqual(
            [],
        );
    });

    it("sends once for two tabs", async () => {
        const id = await ignoredMiss();
        const other = await page();

        await Promise.all([recover(id), other.recover(id)]);

        expect(answers()).toEqual(["answer 2000 1", "answer 2000 3"]);
        expect(texts().filter((x) => /not recovered|couldn't/.test(x))).toEqual(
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
        expect(buttons()).toEqual([]);
        delete world().before.answerCards;
        await t.settled();
        expect(answers()).toEqual(["answer 2000 1", "answer 2000 3"]);
    });

    it("keeps the entries logged meanwhile", async () => {
        const id = await ignoredMiss();
        world().onHydrate = () => t.addNotification("warn", "Meanwhile");

        await recover(id);

        expect(texts()).toContain("Meanwhile");
        expect(buttons()).toEqual([]);
    });
});

describe("misses still in wrap-up, ignored", () => {
    it("sends an Again for each, and tells a later miss again", async () => {
        await recover(await ignoredWrapup());

        expect(answers()).toEqual(["answer 2000 1", "answer 2000 1"]);
        expect(buttons()).toEqual([]);
        expect(texts()).toContainEqual(
            expect.stringMatching(
                /^gp20: Recovered 2 misses still in wrap-up /,
            ),
        );
        review(20).misses = 3;
        await t.full();
        expect(texts().at(-1)).toMatch(/^gp20: Detected 1 miss still/);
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
        expect(buttons()).toEqual([]);
        expect(texts().at(-1)).toBe(
            "gp20: not recovered, this item has changed since.",
        );
    });
});

describe("the button's log entry", () => {
    it("is logged by a quiet sync, which logs nothing else", async () => {
        await ignoredMiss();

        expect(texts()).toEqual([expect.stringMatching(/^gp20: Detected /)]);
    });

    it("is logged once by a sync that shows its notices", async () => {
        elsewhere(11, 2);
        off("older");

        await t.syncDue({ manual: true });

        expect(texts().filter((x) => x.includes("Detected"))).toHaveLength(1);
        expect(buttons()).toHaveLength(1);
    });

    it("loses only its button, leaving what was read and the other entries", async () => {
        t.addNotification("warn", "Before");
        const id = await ignoredMiss();
        t.markNotificationsRead();
        t.addNotification("warn", "After");
        const before = log();

        t.removeRecover(id);

        expect(log()).toEqual(before.map(({ recover: _, ...entry }) => entry));
        expect(t.unreadCounts()).toEqual({ errors: 0, warnings: 1 });
    });

    it("loads beside entries stored without one", () => {
        const old = { id: 1, at: NOW, kind: "ok", text: "Old" };
        world().gm.set("notifications", [old]);

        expect(log()).toEqual([old]);
    });

    it("is no worse with a broken one than with any broken entry", () => {
        const old = { id: 1, at: NOW, kind: "ok", text: "Old" };
        const broken = { ...old, id: 2, recover: { kind: "found" } };
        world().gm.set("notifications", [old, broken]);

        expect(log()).toEqual([]);
    });
});
