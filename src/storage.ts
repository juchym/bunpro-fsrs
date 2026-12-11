/** Script settings in Tampermonkey's storage. Anki stays the source of truth. */
import { z } from "zod/mini";
import { GM_getValue, GM_setValue } from "$";

const AnkiLinkSchema = z.object({
    deckId: z.number(),
    deckName: z.string(),
    noteTypeId: z.number(),
    noteTypeName: z.string(),
    linkedAt: z.string(),
});
export type AnkiLink = z.infer<typeof AnkiLinkSchema>;

const LINK_KEY = "ankiLink";

export function loadLink(): AnkiLink | null {
    const parsed = AnkiLinkSchema.safeParse(
        GM_getValue<unknown>(LINK_KEY, null),
    );
    return parsed.success ? parsed.data : null;
}

/** Dispatched on `window` when a link is saved or removed, so open panels can reload. */
export const LINK_EVENT = "bunpro-fsrs:linked";

export function saveLink(link: AnkiLink): void {
    GM_setValue(LINK_KEY, link);
    window.dispatchEvent(new Event(LINK_EVENT));
}

/** Unlink: forget the deck and any answers still waiting for it. */
export function clearLink(): void {
    GM_setValue(LINK_KEY, null);
    savePending([]);
    window.dispatchEvent(new Event(LINK_EVENT));
}

/** Calls `onChange` whenever a link is saved or removed in this tab; returns the unsubscribe. */
export function onLinkChanged(onChange: () => void): () => void {
    window.addEventListener(LINK_EVENT, onChange);
    return () => window.removeEventListener(LINK_EVENT, onChange);
}

/** Answers Anki didn't take yet (not running, card open in its reviewer, …). */
const PendingAnswerSchema = z.object({
    reviewId: z.number(),
    correct: z.boolean(),
    at: z.number(),
});
export type PendingAnswer = z.infer<typeof PendingAnswerSchema>;

const PENDING_KEY = "pendingAnswers";

export function loadPending(): PendingAnswer[] {
    const parsed = z
        .array(PendingAnswerSchema)
        .safeParse(GM_getValue<unknown>(PENDING_KEY, []));
    return parsed.success ? parsed.data : [];
}

export function savePending(pending: PendingAnswer[]): void {
    GM_setValue(PENDING_KEY, pending);
}

/** Drops waiting answers for reviews whose stubs were deleted. */
export function dropPending(reviewIds: ReadonlySet<number>): void {
    const pending = loadPending();
    const kept = pending.filter((p) => !reviewIds.has(p.reviewId));
    if (kept.length !== pending.length) savePending(kept);
}

/** Item types whose new lessons are bridged automatically (off unless switched on). */
const AutoBridgeSchema = z.object({
    GrammarPoint: z.boolean(),
    Vocab: z.boolean(),
});
export type AutoBridge = z.infer<typeof AutoBridgeSchema>;

const AUTO_BRIDGE_KEY = "autoBridge";

export function loadAutoBridge(): AutoBridge {
    const parsed = AutoBridgeSchema.safeParse(
        GM_getValue<unknown>(AUTO_BRIDGE_KEY, null),
    );
    return parsed.success ? parsed.data : { GrammarPoint: false, Vocab: false };
}

export function saveAutoBridge(value: AutoBridge): void {
    GM_setValue(AUTO_BRIDGE_KEY, value);
}
