/**
 * The built userscript in a real browser, on a simulated Bunpro page, with the
 * fake Bunpro and AnkiConnect behind it. Tampermonkey is a stand-in
 * (tampermonkey.ts): this tests neither Tampermonkey nor Bunpro's real pages.
 */
import { readdir, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";

import {
    afterAll,
    afterEach,
    beforeAll,
    beforeEach,
    describe,
    expect,
    inject,
    it,
} from "vitest";

import {
    D,
    holdAnki,
    nextOf,
    resetWorld,
    review,
    setup,
    world,
} from "../fakes/world";
import { type Session, session, type Tab, until } from "./harness";
import { launch, type Launched } from "./launch";

let launched: Launched | undefined;
let context: Session | undefined;

beforeAll(async () => {
    launched = await launch();
});
afterAll(async () => {
    await launched?.close();
});
beforeEach(() => {
    resetWorld();
});

function running(): Launched {
    if (!launched) throw new Error("The browser didn't start.");
    return launched;
}

/** A new context for the test, the values in Tampermonkey's storage first. */
async function start(values?: Record<string, unknown>): Promise<Session> {
    context = await session(running(), inject("userscript"), values);
    return context;
}
// No error or warning in the console, no unexpected request.
afterEach(async () => {
    const opened = context;
    context = undefined;
    expect((await opened?.close()) ?? []).toEqual([]);
});

/** An item due now in both at its interval's stage, 5 answers, no misses. */
const due = (gp: number) => ({
    gp,
    streak: 7,
    isDue: true,
    studied: 5,
    acc: 100,
    counts: "5/0",
    next: Date.now() - 1000,
});
/** Due in Anki, but not on Bunpro. */
const onlyInAnki = (gp: number) => ({ ...due(gp), next: Date.now() + 10 * D });

const answers = () => world().anki.filter((a) => a.startsWith("answer"));

const STATUS = "#bunpro-fsrs-status >>> ";
const SETTINGS = "#bunpro-fsrs-settings >>> ";
const ENTRIES = `${SETTINGS}ul.notifications li .text`;

async function click(tab: Tab, selector: string): Promise<void> {
    const element = await tab.page.waitForSelector(selector, { visible: true });
    await element?.click();
}

const shown = (tab: Tab): Promise<string[]> =>
    tab.page.$$eval(ENTRIES, (all) => all.map((e) => e.textContent));

const shows = (tab: Tab, count: number) =>
    until(
        async () => (await shown(tab)).length === count,
        `${count} Log entries shown`,
    );

async function openLog(tab: Tab): Promise<void> {
    await tab.page.evaluate(() => window.__tm.menu("Settings"));
    await click(tab, `${SETTINGS}button[role=tab]:nth-of-type(3)`);
}

/** The texts of the Log's database, which is there once the script opened it. */
const stored = (tab: Tab): Promise<string[]> =>
    tab.page.evaluate(async () => {
        const name = "bunpro-fsrs-log";
        const all = await indexedDB.databases();
        if (!all.some((db) => db.name === name)) return [];
        return new Promise<string[]>((resolve, reject) => {
            const opening = indexedDB.open(name);
            opening.onerror = () => reject(new Error("can't open the Log"));
            opening.onsuccess = () => {
                const db = opening.result;
                const request = db
                    .transaction("entries")
                    .objectStore("entries")
                    .getAll();
                request.onsuccess = () => {
                    db.close();
                    resolve(
                        (request.result as { text: string }[]).map(
                            (e) => e.text,
                        ),
                    );
                };
            };
        });
    });

const logged = (tab: Tab, part: string) =>
    until(
        async () => (await stored(tab)).some((text) => text.includes(part)),
        `a Log entry with "${part}"`,
    );

/** Entries as versions up to 1.0.1 kept them. */
const oldLog = (count: number) =>
    Array.from({ length: count }, (_, i) => ({
        id: i + 1,
        at: Date.now() - (count - i) * 1000,
        kind: "ok",
        text: `entry ${String(i + 1).padStart(3, "0")}`,
    }));

describe("the browser", () => {
    it("lets no request out that interception doesn't answer", async () => {
        let hits = 0;
        const server = createServer((_, res) => {
            hits++;
            res.end("reached");
        });
        await new Promise<void>((resolve) =>
            server.listen(0, "127.0.0.1", resolve),
        );
        const unhooked = await running().browser.createBrowserContext();
        try {
            const address = server.address();
            const port = typeof address === "object" ? address?.port : 0;
            // The server is there for whoever can reach it.
            await fetch(`http://127.0.0.1:${port}/`);
            for (const host of ["127.0.0.1", "localhost"]) {
                // A new tab each: Zen's error page may still be loading.
                const page = await unhooked.newPage();
                // And it never fires "load".
                await expect(
                    page.goto(`http://${host}:${port}/`, {
                        waitUntil: "domcontentloaded",
                    }),
                ).rejects.toThrow(/proxy/i);
            }
            expect(hits).toBe(1);
        } finally {
            await unhooked.close();
            server.close();
        }
    });

    it("fails a test on a request the simulator doesn't answer", async () => {
        const tab = await (await start()).open();
        await tab.page.evaluate(() =>
            fetch("https://bunpro.invalid/x").catch(() => null),
        );
        // Taken here: afterEach would fail this test with it.
        const opened = context;
        context = undefined;
        expect(await opened?.close()).toContain(
            "unexpected request: GET bunpro.invalid/x",
        );
    });
});

describe("the built userscript", () => {
    it("starts before the page's scripts and syncs", async () => {
        setup([onlyInAnki(60)]);
        const tab = await (await start()).open();
        const { sim, startedAt } = await tab.page.evaluate(() => ({
            sim: {
                hookedAtStart: window.sim.hookedAtStart,
                firstScriptAt: window.sim.firstScriptAt,
            },
            startedAt: window.__tm.startedAt,
        }));
        expect(sim.hookedAtStart).toBe(true);
        expect(startedAt).toBeLessThanOrEqual(sim.firstScriptAt);
        await tab.page.waitForSelector(`${STATUS}button.indicator`, {
            visible: true,
        });
        await tab.checked("load");
        expect(world().searches.length).toBeGreaterThan(0);
        expect(world().bunpro).toEqual(["set 600 8", "set 600 7"]);
        expect(nextOf(60)).toBeLessThanOrEqual(Date.now());
    });

    it("sends the answers to Anki, moves the items and logs it", async () => {
        setup([due(60), due(64)]);
        const tab = await (await start()).open();
        await tab.checked("load");

        const reply = await tab.page.evaluate(() =>
            window.sim.answer(600, true),
        );
        expect(reply).toBe('{"sim":"answer 600"}');
        await logged(tab, "gp60: stage 7 → 7");
        await tab.page.evaluate(() => window.sim.answer(640, false));
        await logged(tab, "gp64: Again sent to Anki");
        // The wrap-up asks the missed item again.
        await tab.page.evaluate(() => window.sim.answer(640, true));
        await logged(tab, "gp64: stage 7 →");

        expect(answers()).toEqual([
            "answer 6000 3",
            "answer 6400 1",
            "answer 6400 3",
        ]);
        expect(review(60).streak).toBe(7);
        expect(nextOf(64)).toBeGreaterThan(Date.now());
        await openLog(tab);
        const entries = await until(async () => {
            const all = await shown(tab);
            return all.length === (await stored(tab)).length && all;
        }, "the Log tab");
        for (const text of entries)
            expect(text).toMatch(/^gp\d+: .+\. Reason: .+\.$/);
        expect(entries).toContain(
            "gp60: Good sent to Anki → review, 10 d. Reason: answered Correct on Bunpro.",
        );
    });

    it("sees the page's lesson quiz and stage changes, leaving the replies alone", async () => {
        setup([{ ...onlyInAnki(60), isDue: false, streak: 7 }]);
        const tab = await (await start()).open();
        await tab.checked("load");
        const quiz = await tab.page.evaluate(() => window.sim.lessonQuiz());
        expect(JSON.parse(quiz)).toMatchObject({
            pending_attempt: [{ data: { id: "600" } }],
        });
        const changed = await tab.page.evaluate(() =>
            window.sim.setStage(600, 3),
        );
        expect(JSON.parse(changed)).toMatchObject({
            data: [{ attributes: { streak: 3 } }],
        });
        // Lowering made it due, though Anki isn't: parked again.
        await tab.checked("action only 1");
        expect(review(60).streak).toBe(7);
    });

    it("holds a review session's start until the due items are due", async () => {
        setup([{ ...onlyInAnki(60), isDue: false, streak: 7 }]);
        const tab = await (await start()).open();
        await tab.checked("load");
        const stub = world().stubs.get(6000);
        if (stub) stub.isDue = true;
        const reply = await tab.page.evaluate(() => window.sim.startSession());
        expect(JSON.parse(reply)).toMatchObject({
            pending_attempt: [{ data: { id: "600" } }],
        });
    });

    it("holds a session's start 5 s at most when Anki doesn't answer", async () => {
        setup([due(60)]);
        const tab = await (await start()).open();
        await tab.checked("load");
        const hold = holdAnki("findCards");
        const took = await tab.page.evaluate(async () => {
            const from = performance.now();
            await window.sim.startSession();
            return performance.now() - from;
        });
        expect(took).toBeGreaterThan(4_900);
        expect(took).toBeLessThan(8_000);
        hold.release();
        await tab.checked("session quick");
    });

    it("holds a session's start only as long as the setting says", async () => {
        setup([due(61)]);
        const tab = await (await start({ sessionHoldSeconds: 1 })).open();
        await tab.checked("load");
        const hold = holdAnki("findCards");
        const took = await tab.page.evaluate(async () => {
            const from = performance.now();
            await window.sim.startSession();
            return performance.now() - from;
        });
        expect(took).toBeGreaterThan(900);
        expect(took).toBeLessThan(4_000);
        hold.release();
        await tab.checked("session quick");
    });

    it("opens Settings, searches, shows more, exports and clears the Log", async () => {
        const tab = await (await start({ notifications: oldLog(130) })).open();
        await tab.checked("load");
        await openLog(tab);
        await shows(tab, 100);
        await click(tab, `${SETTINGS}button.more`);
        await shows(tab, 130);

        const search = `${SETTINGS}input[type=search]`;
        await click(tab, search);
        await tab.page.keyboard.type("entry 007");
        await shows(tab, 1);
        expect(await shown(tab)).toEqual(["entry 007"]);
        for (let i = 0; i < "entry 007".length; i++)
            await tab.page.keyboard.press("Backspace");
        await shows(tab, 100);

        await click(tab, `${SETTINGS}button[aria-label="Export the Log"]`);
        const file = await until(async () => {
            const [name] = await readdir(running().downloads);
            if (!name?.endsWith(".json")) return null;
            const path = join(running().downloads, name);
            const content = await readFile(path, "utf8");
            // Still being written while it doesn't end the object.
            if (!content.endsWith("}")) return null;
            await rm(path);
            return JSON.parse(content) as { entries: { text: string }[] };
        }, "the exported file");
        expect(file.entries.map((e) => e.text)).toEqual(
            oldLog(130).map((e) => e.text),
        );

        const clear = `${SETTINGS}button[aria-label="Clear the Log"]`;
        await click(tab, clear);
        await click(tab, `${SETTINGS}.log-toolbar button:not(.danger)`);
        await tab.page.waitForSelector(clear);
        expect(await stored(tab)).toHaveLength(130);
        await click(tab, clear);
        await click(tab, `${SETTINGS}.log-toolbar button.danger`);
        await until(
            async () => (await stored(tab)).length === 0,
            "an empty Log",
        );
        await shows(tab, 0);
    });

    it("moves the Log of 1.0.1 to the database, once", async () => {
        const tab = await (await start({ notifications: oldLog(3) })).open();
        const texts = ["entry 003", "entry 002", "entry 001"];
        for (const load of ["first", "after a reload"]) {
            if (load !== "first") {
                tab.lines.length = 0;
                await tab.page.reload();
            }
            await tab.checked("load");
            await openLog(tab);
            await shows(tab, 3);
            expect(await shown(tab), load).toEqual(texts);
            expect(
                await tab.page.evaluate(() =>
                    localStorage.getItem("tm:notifications"),
                ),
            ).toBeNull();
        }
    });

    it("sends an answer once with two tabs syncing", async () => {
        setup([due(60)]);
        const both = await start();
        const a = await both.open();
        const b = await both.open();
        await a.checked("load");
        await b.checked("load");
        const hold = holdAnki("answerCards");
        await a.page.evaluate(() => window.sim.answer(600, true));
        await hold.asked;
        await b.page.evaluate(() => window.__tm.menu("Sync with Anki now"));
        // B waits for A's lock; without one it would send the answer itself.
        await until(
            async () =>
                answers().length > 0 ||
                (await b.page.evaluate(async () =>
                    (await navigator.locks.query()).pending?.some(
                        (lock) => lock.name === "bunpro-fsrs-forward",
                    ),
                )),
            "B's sync to reach the queue",
        );
        hold.release();
        await b.checked("manual full");
        await logged(a, "gp60: stage 7 → 7");
        expect(answers()).toEqual(["answer 6000 3"]);
    });

    it("shows an entry written in one tab in the other's open Log", async () => {
        setup([due(60)]);
        const both = await start();
        const a = await both.open();
        const b = await both.open();
        await a.checked("load");
        await b.checked("load");
        await openLog(b);
        await a.page.evaluate(() => window.sim.answer(600, true));
        await until(
            async () =>
                (await shown(b)).some((text) =>
                    text.startsWith("gp60: Good sent to Anki"),
                ),
            "the entry in B's Log",
        );
    });

    it("keeps an answer while Anki is unreachable, over its tab closing", async () => {
        setup([due(60)]);
        const both = await start();
        const a = await both.open();
        await a.checked("load");
        world().ankiDown = true;
        await a.page.evaluate(() => window.sim.answer(600, true));
        await logged(a, "not sent to Anki yet");
        await a.page.close();
        expect(answers()).toEqual([]);
        world().ankiDown = false;
        const b = await both.open();
        await b.checked("load");
        await logged(b, "gp60: stage 7 → 7");
        await b.page.evaluate(() => window.__tm.menu("Sync with Anki now"));
        await b.checked("manual full");
        expect(answers()).toEqual(["answer 6000 3"]);
    });

    it("shows the bridge button on an item page, and takes it away", async () => {
        setup([due(1030)]);
        world().stubs.clear();
        world().items = [
            { type: "Vocab", id: 1030, title: "銀行", slug: "銀行" },
        ];
        const tab = await (await start()).open();
        await tab.checked("load");
        const bridge = `${STATUS}button[aria-label="Bridge to Anki"]`;
        await click(tab, `${STATUS}button.indicator`);
        expect(await tab.page.$(bridge)).toBeNull();
        await tab.page.evaluate(() => window.sim.visit("/vocabs/銀行"));
        // The row closes on another page.
        await tab.page.waitForSelector(bridge);
        await click(tab, `${STATUS}button.indicator`);
        await tab.page.waitForSelector(bridge, { visible: true });
        await tab.page.evaluate(() => history.back());
        await until(
            async () => (await tab.page.$(bridge)) === null,
            "the button to go",
        );
    });
});
