// @vitest-environment happy-dom
/** The panel on item pages: bridging one item, its stats, unbridging it. */
import { cleanup, fireEvent, render, screen } from "@testing-library/preact";
import { h } from "preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
    DAY0,
    FSRS6_DEFAULTS,
    resetWorld,
    review,
    setup,
    stub,
    world,
} from "./fakes/world";

const NOW = new Date(2026, 11, 13, 10, 0).getTime();
const D = 86400e3;
const LINK = {
    deckId: 1,
    deckName: "Bunpro",
    noteTypeId: 2,
    noteTypeName: "Bunpro stub",
    linkedAt: "2026-12-11T00:00:00.000Z",
    bunproUserId: 1,
    bunproUsername: "user1",
};

const settings = vi.hoisted(() => ({ opened: 0 }));
vi.mock("@/ui/dialog", () => ({
    openSettings: () => settings.opened++,
}));

let storage: typeof import("@/storage");

beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    resetWorld();
    vi.resetModules();
    settings.opened = 0;
    storage = await import("@/storage");
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

/** Item gp: GrammarPoint gp, slug "s{gp}", with a review and a stub unless told otherwise. */
async function show(
    gp: number,
    { linked = true, stubbed = true, reviewed = true } = {},
) {
    const w = world();
    setup([{ gp, next: NOW + 2 * D }]);
    if (!stubbed) w.stubs.clear();
    if (!reviewed) w.reviews.clear();
    w.items.push({
        type: "GrammarPoint",
        id: gp,
        title: `gp${gp}`,
        slug: `s${gp}`,
    });
    if (linked) storage.saveLink(LINK, { quiet: true });
    const { Bridge } = await import("@/ui/Bridge");
    render(h(Bridge, { type: "GrammarPoint", slug: `s${gp}` }));
}

const button = (name: string | RegExp) => screen.findByRole("button", { name });
const click = async (name: string | RegExp) => {
    fireEvent.click(await button(name));
};
const text = () => document.body.textContent;

describe("before setup", () => {
    it("offers to set up", async () => {
        await show(1, { linked: false });
        await click("Set up Bunpro FSRS");
        expect(settings.opened).toBe(1);
    });

    it("shows the panel again once linked", async () => {
        await show(1, { linked: false });
        await button("Set up Bunpro FSRS");
        storage.saveLink(LINK);
        await button("In Anki ✓");
    });
});

describe("a bridged item", () => {
    it("shows Bunpro's and Anki's schedule", async () => {
        await show(1);
        expect(screen.getByRole("button").textContent).toBe("Bunpro FSRS…");
        await click("In Anki ✓");
        expect(text()).toContain("gp1 in Anki");
        expect(text()).toContain("stage 5, next review");
        expect(text()).toContain("10 reviews, 90% correct");
        expect(text()).toContain("review, interval 10 d, due today");
        expect(text()).toContain("ease 2.50");
        expect(text()).toContain("10 reps, 1 lapses");
        expect(text()).not.toContain("estimates");
        await click("Close");
        await button("In Anki ✓");
    });

    it("shows the FSRS estimate and recall with parameters", async () => {
        const preset = world().presets.get(1);
        if (preset) preset.fsrsParams6 = FSRS6_DEFAULTS;
        await show(1);
        stub(1).due = DAY0 + 3;
        await click("In Anki ✓");
        expect(text()).toMatch(
            /stability \d+ d, difficulty \d+\.\d, recall \d+%/,
        );
        expect(text()).toContain("due in 3 d");
        expect(text()).toContain(
            "No FSRS answer yet: stability and difficulty are estimates.",
        );
    });

    it("shows an overdue stub, a step, and a review Bunpro renewed", async () => {
        await show(1);
        stub(1).due = DAY0 - 2;
        review(1).id = 99;
        review(1).next = null;
        await click("In Anki ✓");
        expect(text()).toContain("2 d overdue");
        expect(text()).toContain("next review —");
        expect(text()).toContain("This item has a new Bunpro review.");
        cleanup();

        await show(2);
        stub(2).queue = 1;
        stub(2).due = Math.floor(NOW / 1000) + 600;
        await click("In Anki ✓");
        expect(text()).toContain("relearning, interval 1 d");
        expect(text()).not.toContain(", due");
    });

    it("says when Bunpro lost the review, and notes Master+", async () => {
        await show(1, { reviewed: false });
        await click("In Anki ✓");
        expect(text()).toContain("not in your reviews");
        cleanup();

        world().hydrateExtra = [
            {
                id: "20",
                attributes: {
                    reviewable_type: "GrammarPoint",
                    reviewable_id: 2,
                    streak: 12,
                    next_review: null,
                    times_studied: 30,
                    accuracy: 100,
                    is_recurring_mastered: true,
                    complete: true,
                },
            },
        ];
        await show(2, { reviewed: false });
        await click("In Anki ✓");
        expect(text()).toContain(
            "Master+ may bring it back early once at Master",
        );
    });

    it("unbridges after asking", async () => {
        await show(1);
        await click("In Anki ✓");
        await click("Unbridge…");
        expect(text()).toContain("Unbridge gp1");
        expect(text()).not.toContain("mastered");
        await click("Cancel");
        await click("In Anki ✓");
        await click("Unbridge…");
        await click("Delete stub");
        await button("Bridge to Anki");
        expect(world().stubs.size).toBe(0);
    });

    it("warns that a mastered item won't come back", async () => {
        await show(1);
        review(1).streak = 12;
        await click("In Anki ✓");
        await click("Unbridge…");
        expect(text()).toContain("It's mastered, so it won't come back");
    });

    it("shows a failed unbridge", async () => {
        await show(1);
        world().before.deleteNotes = () => {
            throw new Error("collection busy");
        };
        await click("In Anki ✓");
        await click("Unbridge…");
        await click("Delete stub");
        expect(await screen.findByText(/collection busy/)).toBeTruthy();
        await click("Try again");
        await button("In Anki ✓");
    });

    it("shows the stub even if Anki's day can't be read at first", async () => {
        world().before["statistics.getToday"] = () => {
            throw new Error("busy");
        };
        await show(1);
        await button("In Anki ✓");
    });
});

describe("an item to bridge", () => {
    it("scales the planned interval by the SRS interval modifier", async () => {
        world().modifiers = { grammar: 2 };
        await show(1, { stubbed: false });
        await click("Bridge to Anki");
        expect(text()).toContain("interval 8 d");
    });

    it("shows the plan, then creates the stub", async () => {
        await show(1, { stubbed: false });
        await click("Bridge to Anki");
        expect(text()).toContain("Bridge gp1 to Anki");
        expect(text()).toContain("interval 4 d, due in 2 d");
        expect(text()).toContain("ease 2.5 (preset has no FSRS-6 parameters)");
        expect(text()).toContain("10 reps, 1 lapses");
        expect(text()).toContain("Deck: Bunpro.");
        expect(text()).not.toContain("Never answered");
        await click("Cancel");
        await click("Bridge to Anki");
        await click("Create stub");
        await button("In Anki ✓");
        expect(stub(1).queue).toBe(2);
    });

    it("explains a never-answered or mastered item's plan, with FSRS", async () => {
        const preset = world().presets.get(1);
        if (preset) preset.fsrsParams6 = FSRS6_DEFAULTS;
        await show(1, { stubbed: false });
        Object.assign(review(1), { studied: 0, streak: 12, next: null });
        await click("Bridge to Anki");
        expect(text()).toMatch(/difficulty \d+\.\d \(ease \d\.\d\d\)/);
        expect(text()).toContain("due today");
        expect(text()).toContain("Never answered on Bunpro");
        expect(text()).toContain(
            "Mastered on Bunpro: it comes back in 730 days.",
        );
    });

    it("shows a failed creation, and an unlink meanwhile", async () => {
        await show(1, { stubbed: false });
        world().before.addNote = () => {
            throw new Error("cannot create note");
        };
        await click("Bridge to Anki");
        await click("Create stub");
        expect(
            await screen.findByText(
                /Couldn't create the stub: Anki didn't add the note/,
            ),
        ).toBeTruthy();
        await click("Try again");
        await click("Bridge to Anki");
        world().gm.delete("ankiLink"); // unlinked in another tab
        await click("Create stub");
        await button("Set up Bunpro FSRS");
    });

    it("can't bridge an item that isn't in your reviews", async () => {
        await show(1, { stubbed: false, reviewed: false });
        const b = await button("Not in your reviews");
        expect((b as HTMLButtonElement).disabled).toBe(true);
    });
});

describe("failures", () => {
    it("refuses another Bunpro account's deck", async () => {
        world().userId = 2;
        await show(1);
        expect(await screen.findByText(/another account|user1/)).toBeTruthy();
    });

    it("shows a request that failed, and tries again", async () => {
        world().failPaths.set("/reviews/hydrate_reviewables", 503);
        await show(1);
        expect(await screen.findByText(/503/)).toBeTruthy();
        world().failPaths.clear();
        await click("Try again");
        await button("In Anki ✓");
    });
});
