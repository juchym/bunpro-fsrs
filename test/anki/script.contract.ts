/**
 * The script's flows, from setup to unbridging, on the real Anki with the
 * simulated Bunpro. Real Anki only: the unit tests run the same flows on the
 * fake, and this checks that real Anki behaves as they assume. Real clock:
 * all times are relative to now.
 */
import { describe, expect, it, onTestFinished } from "vitest";

import {
    answeredElsewhere,
    D,
    H,
    review,
    STUB_TYPE_FIELDS,
    world,
} from "../fakes/world";
import { scheduling, today } from "./backend";
import {
    anki,
    answers,
    cardInfo,
    counts,
    dueItem,
    errors,
    expectInSync,
    linkedScript,
    makeItem,
} from "./script";

type Script = Awaited<ReturnType<typeof linkedScript>>;

/** An answer given on Bunpro's page, sent to Anki before this resolves. */
async function answer({ t }: Script, gp: number, correct: boolean) {
    t.forwardAnswer({
        reviewId: gp * 10,
        correct,
        at: Date.now(),
        token: `${gp}`,
    });
    await t.settled();
}

/** The relearning step of the deck's preset, until the test is over. */
async function lapseStep({ link }: Script, minutes: number) {
    const config = await anki.call<{ lapse: { delays: number[] } }>(
        "getDeckConfig",
        { deck: link.deckName },
    );
    const save = (delays: number[]) =>
        anki.call("saveDeckConfig", {
            config: { ...config, lapse: { ...config.lapse, delays } },
        });
    onTestFinished(async () => {
        await save(config.lapse.delays);
    });
    expect(await save([minutes])).toBe(true);
}

/**
 * A quick sync, with Bunpro's review queue as it is now in the kept copy it
 * uses (the queue counts as just read), and only its own requests recorded.
 */
async function quickSync({ t }: Script) {
    const { readReviewQueue } = await import("@/bunpro/queue");
    await readReviewQueue();
    world().bunpro.length = 0;
    world().hydrated.length = 0;
    await t.quick();
}

const dueDay = async (card: number) => (await scheduling(anki, card)).due?.day;

/** A deck's worth of items: several stages, one due, one never answered, one mastered. */
function deckItems() {
    return [
        makeItem({ streak: 3 }),
        makeItem({ streak: 4 }),
        makeItem({ streak: 5 }),
        makeItem({ streak: 7, accuracy: 90 }),
        makeItem({ streak: 9 }),
        dueItem(),
        makeItem({ streak: 4, studied: 0 }),
        makeItem({ streak: 12, next: Date.now() + 1000 * D }),
    ];
}

async function bridgeAll(script: Script, items = deckItems()) {
    const entries = await Promise.all(items.map((item) => script.entry(item)));
    const run = () =>
        script.bridging.bridgeDeck(
            script.link,
            "Script",
            entries,
            () => undefined,
        );
    return { run, result: await run(), items };
}

const notes = (script: Script) =>
    anki.call<number[]>("findNotes", {
        query: `mid:${script.link.noteTypeId}`,
    });

async function cards(script: Script) {
    return anki.call<number[]>("findCards", {
        query: `mid:${script.link.noteTypeId}`,
    });
}

describe("the script on a real Anki", () => {
    it("creates a deck, preset and note type and links their IDs", async () => {
        const { link, options } = await linkedScript(true);
        const decks =
            await anki.call<Record<string, number>>("deckNamesAndIds");
        const types =
            await anki.call<Record<string, number>>("modelNamesAndIds");
        expect(link).toMatchObject({
            deckName: options.deckName,
            deckId: decks[options.deckName],
            noteTypeName: options.noteTypeName,
            noteTypeId: types[options.noteTypeName],
        });
        expect(
            await anki.call("modelFieldNames", {
                modelName: options.noteTypeName,
            }),
        ).toEqual(STUB_TYPE_FIELDS);
        expect(
            await anki.call("getDeckConfig", { deck: options.deckName }),
        ).toMatchObject({
            name: options.deckName,
            new: { delays: [3], perDay: 0 },
            rev: { perDay: 0 },
            lapse: { delays: [10] },
            desiredRetention: 0.85,
        });
        expect(errors()).toEqual([]);
    });

    it("bridges an item as a review card due on the planned day", async () => {
        const script = await linkedScript();
        const { nextDayAt } = await anki.rpc<{ nextDayAt: string }>(
            "statistics.getToday",
        );
        // Within the third Anki day from today.
        const item = makeItem({
            next: Date.parse(nextDayAt) + 2.5 * D,
            studied: 10,
            accuracy: 90,
        });
        const card = await script.bridge(item);
        const info = await cardInfo(card);
        expect(info).toMatchObject({
            deckName: script.link.deckName,
            type: 2,
            queue: 2,
            interval: 4,
            reps: 10,
            lapses: 1,
        });
        expect(await dueDay(card)).toBe((await today(anki)) + 3);
        expect(await counts(card)).toEqual({
            v: 1,
            times_studied: 10,
            misses: 1,
        });
        expect(errors()).toEqual([]);
    });

    it("bridges a deck once", async () => {
        const script = await linkedScript();
        const { run, result, items } = await bridgeAll(script);
        expect(result).toEqual({ text: "Bridged 8 items.", failed: [] });
        expect(await notes(script)).toHaveLength(8);

        const intervals = [1, 2, 4, 12, 48, 4, 2, 730];
        const day = await today(anki);
        for (const [i, item] of items.entries()) {
            const [card = 0] = await anki.call<number[]>("findCards", {
                query: `mid:${script.link.noteTypeId} "ReviewableId:${item.id}"`,
            });
            expect(await cardInfo(card)).toMatchObject({
                type: 2,
                interval: intervals[i],
            });
            // The due item today; the mastered one anywhere Anki's fuzz
            // puts an interval of 730 days.
            const days = ((await dueDay(card)) ?? NaN) - day;
            if (i === 5) expect(days).toBe(0);
            if (i === 7) {
                expect(days).toBeGreaterThanOrEqual(692);
                expect(days).toBeLessThanOrEqual(769);
            }
        }

        expect(await run()).toEqual({
            text: "Bridged 0 items. 8 were already bridged.",
            failed: [],
        });
        expect(await notes(script)).toHaveLength(8);
        expect(errors()).toEqual([]);
    });

    it("changes nothing in a full sync right after bridging", async () => {
        const script = await linkedScript();
        await bridgeAll(script);
        const all = await cards(script);
        world().bunpro.length = 0;
        await script.t.full();
        // Each is due on both sides, or on neither and at its interval's
        // stage (the mastered one at Master).
        expect(world().bunpro).toEqual([]);
        for (const card of all) expect(await answers(card)).toEqual([]);
        expect(errors()).toEqual([]);
        await expectInSync(all);
    });

    it("sends a correct answer and moves Bunpro to follow", async () => {
        const script = await linkedScript();
        const item = dueItem();
        const card = await script.bridge(item);
        await answer(script, item.id, true);
        expect(await answers(card)).toEqual([3]);
        const { interval } = await cardInfo(card);
        expect(interval).toBeGreaterThan(0);
        expect(review(item.id).next).toBeGreaterThan(Date.now());
        expect(await counts(card)).toMatchObject({
            times_studied: 11,
            misses: 0,
        });
        expect(errors()).toEqual([]);
        await expectInSync([card]);
    });

    it("sends a miss, then its wrap-up", async () => {
        const script = await linkedScript();
        const item = dueItem();
        const card = await script.bridge(item);
        world().bunpro.length = 0;
        await answer(script, item.id, false);
        expect(await answers(card)).toEqual([1]);
        expect((await cardInfo(card)).type).toBe(3);
        expect(world().bunpro).toEqual([]);

        // Bunpro's accuracy, once it counts the answer as missed.
        review(item.id).acc = 90;
        await answer(script, item.id, true);
        expect(await answers(card)).toEqual([1, 3]);
        expect((await cardInfo(card)).type).toBe(2);
        expect(review(item.id).next).toBeGreaterThan(Date.now());
        expect(await counts(card)).toMatchObject({
            times_studied: 11,
            misses: 1,
        });
        expect(errors()).toEqual([]);
        await expectInSync([card]);
    });

    it("makes an item due only in Anki due on Bunpro", async () => {
        const script = await linkedScript();
        const item = makeItem({ streak: 5 });
        const card = await script.bridge(item);
        await anki.call("setDueDate", { cards: [card], days: "0" });
        // With FSRS on, Anki counts the interval from the last review: today.
        expect((await cardInfo(card)).interval).toBe(0);
        await anki.call("setSpecificValueOfCard", {
            card,
            keys: ["ivl"],
            newValues: [4],
            warning_check: true,
        });
        world().bunpro.length = 0;
        await script.t.full();
        // 4 d gives the stage it's at: raised, then lowered to it.
        expect(world().bunpro).toEqual([
            `set ${item.id * 10} 6`,
            `set ${item.id * 10} 5`,
        ]);
        expect(review(item.id).streak).toBe(5);
        expect(review(item.id).next).toBeLessThanOrEqual(Date.now());
        expect(errors()).toEqual([]);
        await expectInSync([card]);
    });

    it("parks an item due only on Bunpro", async () => {
        const script = await linkedScript();
        const item = makeItem({ streak: 5 });
        const card = await script.bridge(item);
        review(item.id).next = Date.now() - H;
        await script.t.full();
        expect(review(item.id).streak).toBe(5);
        expect(review(item.id).next).toBeGreaterThan(Date.now());
        expect(errors()).toEqual([]);
        await expectInSync([card]);
    });

    it("parks items due only on Bunpro in a quick sync, but not one relearning in Anki", async () => {
        const script = await linkedScript();
        const [first, second, idle, relearning] = [
            makeItem({ streak: 5 }),
            makeItem({ streak: 5 }),
            makeItem({ streak: 5 }),
            makeItem({ streak: 5 }),
        ];
        const all = [
            await script.bridge(first),
            await script.bridge(second),
            await script.bridge(idle),
            await script.bridge(relearning),
        ] as const;
        const card = all[3];
        // A step past the learn-ahead, or Anki would count the card as due.
        await lapseStep(script, 60);
        await anki.call("answerCards", {
            answers: [{ cardId: card, ease: 1 }],
        });
        for (const item of [first, second, relearning])
            review(item.id).next = Date.now() - H;

        await quickSync(script);
        // The idle search alone finds them: asking about the relearning item
        // at all would mean it was found too.
        expect(new Set(world().hydrated)).toEqual(
            new Set([first.id, second.id]),
        );
        expect(world().bunpro.sort()).toEqual(
            [first, second]
                .flatMap(({ id }) => [`set ${id * 10} 4`, `set ${id * 10} 5`])
                .sort(),
        );
        expect(errors()).toEqual([]);
        await expectInSync([...all]);
    });

    it("follows cards due or new in Anki in a quick sync", async () => {
        const script = await linkedScript();
        const due = makeItem({ streak: 5 });
        const reset = makeItem();
        const both = dueItem();
        const dueCard = await script.bridge(due);
        const resetCard = await script.bridge(reset);
        await script.bridge(both);
        await anki.call("setDueDate", { cards: [dueCard], days: "0" });
        // As in the full sync's flow above: 4 d is the stage it's at.
        await anki.call("setSpecificValueOfCard", {
            card: dueCard,
            keys: ["ivl"],
            newValues: [4],
            warning_check: true,
        });
        await anki.call("forgetCards", { cards: [resetCard] });
        // Due on both sides at another stage: a full check's to correct.
        review(both.id).streak = 7;

        await quickSync(script);
        expect(world().bunpro.sort()).toEqual(
            [
                `set ${due.id * 10} 6`,
                `set ${due.id * 10} 5`,
                `remove ${reset.id * 10}`,
            ].sort(),
        );
        expect(review(due.id).next).toBeLessThanOrEqual(Date.now());
        expect(review(reset.id).removed).toBe(true);
        expect(errors()).toEqual([]);
        await expectInSync([dueCard, resetCard]);
    });

    it("removes an item reset in Anki from Bunpro's reviews", async () => {
        const script = await linkedScript();
        const item = makeItem();
        const card = await script.bridge(item);
        await anki.call("forgetCards", { cards: [card] });
        await script.t.full();
        expect(review(item.id).removed).toBe(true);
        expect(await counts(card)).toMatchObject({
            times_studied: 0,
            misses: 0,
        });
        expect(errors()).toEqual([]);
        await expectInSync([card]);
    });

    it("adds back and parks an item removed on Bunpro", async () => {
        const script = await linkedScript();
        const item = makeItem({ streak: 5 });
        const card = await script.bridge(item);
        Object.assign(review(item.id), {
            streak: 0,
            next: null,
            removed: true,
        });
        world().bunpro.length = 0;
        await script.t.full();
        expect(world().bunpro).toEqual([
            `add ${item.id * 10}`,
            `set ${item.id * 10} 5`,
        ]);
        expect(errors()).toEqual([]);
        await expectInSync([card]);
    });

    it("brings in an answer given elsewhere, once", async () => {
        const script = await linkedScript();
        const item = makeItem({ streak: 5 });
        const card = await script.bridge(item);
        // Bunpro counted it and moved the item on.
        Object.assign(review(item.id), {
            studied: 11,
            streak: 6,
            next: Date.now() + 8 * D,
        });
        answeredElsewhere(item.id, 0, true);
        await script.t.full();
        expect(await answers(card)).toEqual([3]);
        expect(await counts(card)).toMatchObject({ times_studied: 11 });
        expect(errors()).toEqual([]);
        await expectInSync([card]);

        world().bunpro.length = 0;
        await script.t.full();
        expect(await answers(card)).toEqual([3]);
        expect(world().bunpro).toEqual([]);
        expect(errors()).toEqual([]);
        await expectInSync([card]);
    });

    it("doesn't send an answer to a suspended card, and warns", async () => {
        const script = await linkedScript();
        const item = dueItem();
        const card = await script.bridge(item);
        await anki.call("suspend", { cards: [card] });
        await answer(script, item.id, true);
        expect(await answers(card)).toEqual([]);
        expect(world().notices).toContainEqual({
            kind: "warn",
            stats: expect.any(Array) as unknown,
            text: `${item.title}: Good not sent to Anki. Reason: its card is suspended; unsuspend it to keep it in step.`,
        });
        await script.t.full();
        expect(await answers(card)).toEqual([]);
        expect(world().notices.filter((n) => n.kind === "warn")).toHaveLength(
            1,
        );
        expect(errors()).toEqual([]);
        await expectInSync([card]);
    });

    it("unlinks and relinks the deck with its stubs", async () => {
        const script = await linkedScript();
        const { t, link } = script;
        await bridgeAll(script);
        const all = await cards(script);
        const linking = await import("@/anki/link");
        await t.clearLink();

        const check = await linking.checkDeck({
            name: link.deckName,
            id: link.deckId,
        });
        expect(check).toMatchObject({
            stubCount: 8,
            found: 8,
            problems: [],
            warnings: [],
        });
        const again = await linking.link(check);
        expect(again).toMatchObject({
            deckId: link.deckId,
            noteTypeId: link.noteTypeId,
        });
        t.saveLink(again);

        world().bunpro.length = 0;
        await t.full();
        expect(world().bunpro).toEqual([]);
        for (const card of all) expect(await answers(card)).toEqual([]);
        expect(errors()).toEqual([]);
        await expectInSync(all);
    });

    it("keeps an answer while Anki is unreachable and sends it once", async () => {
        const script = await linkedScript();
        const item = dueItem();
        const card = await script.bridge(item);
        world().ankiDown = true;
        await answer(script, item.id, true);
        expect(await script.t.loadAnswers()).toHaveLength(1);
        expect(errors()).toEqual([
            expect.stringContaining("Answer not sent to Anki yet"),
        ]);

        world().ankiDown = false;
        world().notices.length = 0;
        await script.t.full();
        expect(await answers(card)).toEqual([3]);
        expect(await script.t.loadAnswers()).toEqual([]);
        await script.t.full();
        expect(await answers(card)).toEqual([3]);
        expect(errors()).toEqual([]);
        await expectInSync([card]);
    });

    it("unbridges one item, then deletes all stubs", async () => {
        const script = await linkedScript();
        const { stubs, bridging, link } = script;
        const items = [makeItem(), makeItem(), makeItem()] as const;
        await bridgeAll(script, [...items]);
        const bridged = await stubs.bridgedItems(link);
        const gone = bridged.get(`GrammarPoint:${items[0].id}`);
        if (!gone) throw new Error("the first item has no stub");
        await bridging.unbridge(items[0].title, [gone]);
        const left = await notes(script);
        expect(left).toHaveLength(2);
        expect(left).not.toContain(gone.noteId);

        const rest = await stubs.bridgedItems(link);
        await stubs.deleteStubs([...rest.values()]);
        expect(
            await anki.call("findCards", { query: `did:${link.deckId}` }),
        ).toEqual([]);
        expect(errors()).toEqual([]);
    });
});
