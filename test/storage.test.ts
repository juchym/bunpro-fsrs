/** What the script keeps in Tampermonkey's storage, and the link-changed event. */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { resetWorld, world } from "./fakes/world";

let st: typeof import("@/storage");
const LINK = {
    deckId: 1,
    deckName: "Bunpro",
    noteTypeId: 2,
    noteTypeName: "Bunpro stub",
    linkedAt: "2026-12-11T00:00:00.000Z",
};

beforeEach(async () => {
    resetWorld();
    vi.resetModules();
    st = await import("@/storage");
});

describe("the link", () => {
    it("tells every listener when it changes, unless asked not to", () => {
        const heard: string[] = [];
        const stop = st.onLinkChanged(() => heard.push("a"));
        st.onLinkChanged(() => heard.push("b"));
        st.saveLink(LINK);
        expect(heard).toEqual(["a", "b"]);
        st.saveLink(LINK, { quiet: true });
        expect(heard).toHaveLength(2);
        stop();
        st.clearLink();
        expect(heard).toEqual(["a", "b", "b"]);
    });

    it("forgets the answers still waiting when cleared", () => {
        st.saveLink(LINK);
        st.savePending([{ reviewId: 10, correct: true, at: 1 }]);
        st.clearLink();
        expect(st.loadLink()).toBeNull();
        expect(st.loadPending()).toEqual([]);
    });
});

describe("waiting answers", () => {
    it("drops those of the given reviews, and writes only if any went", () => {
        // Stored with a field the schema doesn't know: a write drops it.
        world().gm.set("pendingAnswers", [
            { reviewId: 10, correct: true, at: 1, extra: 1 },
            { reviewId: 20, correct: false, at: 2, extra: 1 },
        ]);
        st.dropPending(new Set([30]));
        expect(world().gm.get("pendingAnswers")).toHaveLength(2);
        expect(world().gm.get("pendingAnswers")).toContainEqual(
            expect.objectContaining({ extra: 1 }),
        );
        st.dropPending(new Set([10]));
        expect(world().gm.get("pendingAnswers")).toEqual([
            { reviewId: 20, correct: false, at: 2 },
        ]);
    });
});
