/**
 * What script.contract.ts runs on: the script linked to a deck of its own in
 * the real, throwaway Anki, and the simulated Bunpro. Anki's side is read with
 * direct requests, not the script's readers, so a script bug can't hide itself.
 */
import { expect, inject } from "vitest";

import type { CreateOptions } from "@/anki/setup";
import type { AnkiLink } from "@/storage";

import { load } from "../load";
import { D, H, resetWorld, review, world } from "../fakes/world";
import { next, realAnki } from "./backend";

export const anki = realAnki();

/** Bunpro's stage intervals in days, as docs/invariants.md's rule 6 reads them. */
const STAGE_DAYS = [0, 1 / 6, 1 / 3, 1, 2, 4, 8, 12, 24, 48, 96, 176, 730];

/** The stage an Anki interval asks for under "Later": the lowest at least as long. */
function stageFor(days: number): number {
    const stage = STAGE_DAYS.findIndex((d, i) => i > 0 && d >= days);
    return stage === -1 ? 12 : stage;
}

/** The link the flows share: making one takes a second. */
let shared: { link: AnkiLink; options: CreateOptions } | undefined;

/** "Create new", as Settings does it. */
async function createLink(desiredRetention: number) {
    const setup = await import("@/anki/setup");
    const n = next();
    const options = {
        deckName: `Script deck ${n}`,
        noteTypeName: `Script type ${n}`,
        desiredRetention,
        clonePresetId: 1,
    };
    const state = await setup.preflight();
    expect(await setup.validate(options, state)).toEqual([]);
    const link = await setup.createNew(options, state, () => {});
    return { link, options };
}

/**
 * A fresh page load, linked to a deck, preset and note type in Anki: the shared
 * ones, emptied of the last test's stubs, or new ones if `fresh`.
 */
export async function linkedScript(fresh = false) {
    resetWorld();
    world().realAnki = inject("ankiUrl");
    const t = await load();
    const [stubs, bridging, items, account] = await Promise.all([
        import("@/anki/stubs"),
        import("@/bridge/bridgeItems"),
        import("@/bunpro/items"),
        import("@/bunpro/account"),
    ]);
    if (shared && !fresh)
        await anki.call("deleteNotes", {
            notes: await anki.call<number[]>("findNotes", {
                query: `mid:${shared.link.noteTypeId}`,
            }),
        });
    else shared = await createLink(0.85);
    const { link, options } = shared;
    t.saveLink(link);

    /** An entry to bridge, planned as the panels do. */
    const entry = async (item: Item) => {
        const [preset, today, [found], modifier] = await Promise.all([
            stubs.readLinkedPreset(link),
            stubs.ankiDay(),
            items.fetchReviewsFor([item]),
            account.intervalModifier(item.type),
        ]);
        if (!found) throw new Error(`no review for ${item.title}`);
        const plan = stubs.planStub(
            found,
            preset.config,
            today,
            modifier,
            t.stageRule.load(),
        );
        return { item, review: found, plan };
    };
    /** Bridges one item, as its page does; its card. */
    const bridge = async (item: Item) => {
        await bridging.bridgeItem(link, await entry(item));
        return cardOf(link.noteTypeId, item);
    };
    return { t, link, stubs, bridging, options, entry, bridge };
}

interface Item {
    type: "GrammarPoint";
    id: number;
    title: string;
    slug: string;
}

interface Spec {
    streak?: number;
    /** When Bunpro has it next; default: in `streak`'s interval. */
    next?: number;
    studied?: number;
    accuracy?: number;
}

/** A new item in the Bunpro reviews: review ID = item ID · 10. */
export function makeItem(spec: Spec = {}): Item {
    const id = next();
    const streak = spec.streak ?? 5;
    world().reviews.set(id, {
        id: id * 10,
        streak,
        next: spec.next ?? Date.now() + (STAGE_DAYS[streak] ?? 0) * D,
        studied: spec.studied ?? 10,
        acc: spec.accuracy ?? 100,
    });
    return {
        type: "GrammarPoint",
        id,
        title: `gp ${id}`,
        slug: `gp-${id}`,
    };
}

/** An item due now on Bunpro, so its stub is due today. */
export const dueItem = () => makeItem({ next: Date.now() - H });

export interface CardInfo {
    cardId: number;
    note: number;
    deckName: string;
    queue: number;
    type: number;
    interval: number;
    reps: number;
    lapses: number;
    fields: Record<string, { value: string }>;
}

export async function cardInfo(card: number): Promise<CardInfo> {
    const [info] = await anki.call<CardInfo[]>("cardsInfo", { cards: [card] });
    if (!info) throw new Error(`no card ${card}`);
    return info;
}

async function cardOf(noteTypeId: number, item: Item): Promise<number> {
    const cards = await anki.call<number[]>("findCards", {
        query: `mid:${noteTypeId} "ReviewableId:${item.id}"`,
    });
    expect(cards).toHaveLength(1);
    return cards[0] ?? 0;
}

/** The eases of the card's answers (ease 0 is a reschedule), oldest first. */
export async function answers(card: number): Promise<number[]> {
    const rows = await anki.call<
        Record<string, { id: number; ease: number }[]>
    >("getReviewsOfCards", { cards: [card] });
    return Object.values(rows)
        .flat()
        .sort((a, b) => a.id - b.id)
        .flatMap((row) => (row.ease > 0 ? [row.ease] : []));
}

/** The BridgeState field's counts. */
export async function counts(card: number): Promise<unknown> {
    const { fields } = await cardInfo(card);
    return JSON.parse(fields["BridgeState"]?.value ?? "null");
}

export const errors = () =>
    world()
        .notices.filter((n) => n.kind === "error")
        .map((n) => n.text);

/** docs/invariants.md's rules, checked for each card against the simulated Bunpro. */
export async function expectInSync(cards: number[]): Promise<void> {
    const due = await anki.call<number[]>("findCards", {
        query: `(${cards.map((c) => `cid:${c}`).join(" OR ")}) is:due`,
    });
    for (const card of cards) {
        const info = await cardInfo(card);
        const gp = Number(info.fields["ReviewableId"]?.value);
        const r = review(gp);
        const what = `gp ${gp}, card type ${info.type}, ${info.interval} d`;
        const isNew = info.type === 0;
        expect(!r.removed, `${what}: in reviews`).toBe(!isNew);
        if (isNew) continue;
        expect(await counts(card), `${what}: counts`).toMatchObject({
            times_studied: r.studied,
        });
        const isDue = due.includes(card);
        if (isDue)
            expect(r.next, `${what}: due`).toBeLessThanOrEqual(Date.now());
        // Card types 1 and 3 are (re)learning: Bunpro isn't moved.
        if (info.type !== 2) continue;
        if (!isDue)
            expect(r.next, `${what}: not due`).toBeGreaterThan(Date.now());
        // A due item is below Master at most.
        const stage = stageFor(info.interval);
        expect(r.streak, `${what}: stage`).toBe(
            isDue ? Math.min(11, stage) : stage,
        );
    }
}
