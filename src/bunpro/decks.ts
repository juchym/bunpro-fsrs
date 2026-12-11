/**
 * Bunpro decks: what a deck page shows, read through the same API Bunpro's
 * deck pages and wk_anki's fetch_bunpro_deck.py use. The deck code from the
 * page URL (`/decks/{code}/{slug}`) works as the deck's ID.
 */
import { z } from "zod/mini";

import { bunproRequest, BunproError } from "./api";
import type { Item } from "./items";
import { isReviewableType } from "./reviews";

export interface DeckInfo {
    code: string;
    title: string;
    vocabCount: number;
    grammarCount: number;
}

const DeckResponse = z.object({
    deck: z.object({
        data: z.object({
            attributes: z.object({
                deck_code: z.string(),
                title: z.string(),
                vocab_count: z.nullish(z.number()),
                grammar_count: z.nullish(z.number()),
            }),
        }),
    }),
});

export async function fetchDeck(code: string): Promise<DeckInfo> {
    const raw = await bunproRequest<unknown>(
        "GET",
        `/decks/${encodeURIComponent(code)}`,
    );
    const parsed = DeckResponse.safeParse(raw);
    if (!parsed.success)
        throw new BunproError("Bunpro's deck data has an unexpected format.");
    const a = parsed.data.deck.data.attributes;
    return {
        code: a.deck_code,
        title: a.title,
        vocabCount: a.vocab_count ?? 0,
        grammarCount: a.grammar_count ?? 0,
    };
}

/** No filters: every item in the deck. ("new" is the only progress filter that filters.) */
const NO_FILTERS = {
    recent: [],
    progress: [],
    system: [],
    jlpt: [],
    type: [],
};

const MatchesResponse = z.object({
    total: z.number(),
    unit_counts: z.array(
        z.object({
            deck_unit_id: z.union([z.number(), z.string()]),
            count: z.number(),
        }),
    ),
});

const ContentsResponse = z.object({
    contents: z.object({
        data: z.array(
            z.object({
                attributes: z.object({
                    contentable_type: z.string(),
                    contentable_id: z.number(),
                }),
            }),
        ),
        included: z.array(
            z.object({
                id: z.string(),
                attributes: z.object({
                    slug: z.string(),
                    title: z.string(),
                    type_pascal: z.string(),
                }),
            }),
        ),
    }),
    pagy: z.optional(z.object({ pages: z.number() })),
});

const PER_PAGE = 1000;

/**
 * Every item in the deck, in deck order: one request for the unit counts,
 * then one per unit (more for units over PER_PAGE items).
 */
export async function fetchDeckItems(
    code: string,
    onProgress?: (unitsDone: number, units: number) => void,
): Promise<Item[]> {
    const path = `/decks/${encodeURIComponent(code)}/contents`;
    const matches = MatchesResponse.safeParse(
        await bunproRequest<unknown>("POST", `${path}/matches`, {
            filters: NO_FILTERS,
            query: "",
        }),
    );
    if (!matches.success)
        throw new BunproError(
            "Bunpro's deck unit list has an unexpected format.",
        );
    const units = matches.data.unit_counts.filter((u) => u.count > 0);

    const items: Item[] = [];
    for (const [done, unit] of units.entries()) {
        onProgress?.(done, units.length);
        for (let page = 1, pages = 1; page <= pages; page++) {
            const parsed = ContentsResponse.safeParse(
                await bunproRequest<unknown>("POST", path, {
                    page,
                    per_page: PER_PAGE,
                    filters: NO_FILTERS,
                    sorting_order: "default",
                    deck_unit_id: String(unit.deck_unit_id),
                }),
            );
            if (!parsed.success)
                throw new BunproError(
                    "Bunpro's deck contents have an unexpected format.",
                );
            pages = parsed.data.pagy?.pages ?? 1;
            // Grammar points and vocab have separate ID ranges: key by both.
            const info = new Map(
                parsed.data.contents.included.map((i) => [
                    `${i.attributes.type_pascal}:${i.id}`,
                    i.attributes,
                ]),
            );
            for (const { attributes: c } of parsed.data.contents.data) {
                if (!isReviewableType(c.contentable_type)) continue;
                const a = info.get(`${c.contentable_type}:${c.contentable_id}`);
                if (!a) continue;
                items.push({
                    type: c.contentable_type,
                    id: c.contentable_id,
                    title: a.title,
                    slug: a.slug,
                });
            }
        }
    }
    onProgress?.(units.length, units.length);
    if (items.length !== matches.data.total) {
        console.warn(
            `[bunpro-fsrs] deck ${code}: read ${items.length} items, Bunpro counts ${matches.data.total}`,
        );
    }
    return items;
}
