// @vitest-environment happy-dom
/** The panel on item pages: bridging one item, its stats, unbridging it. */
import { cleanup, fireEvent, render, screen } from "@testing-library/preact";
import { h } from "preact";
import {
    afterEach,
    beforeAll,
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from "vitest";

import {
    DAY0,
    atHydrate,
    FSRS6_DEFAULTS,
    holdAnki,
    resetWorld,
    review,
    setup,
    stub,
    world,
} from "./fakes/world";
import { viWaitFor } from "./waitFor";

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

// The first load of everything it imports, in a busy run, is slow.
beforeAll(async () => {
    await import("@/ui/Bridge");
}, 60_000);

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
/** The row button's icon, words and whether it can be clicked. */
const shownButton = () => {
    const b = screen.getAllByRole<HTMLButtonElement>("button").at(0);
    return [
        /lucide-(link[a-z-]*)/.exec(
            b?.querySelector("svg")?.getAttribute("class") ?? "",
        )?.[1],
        b?.getAttribute("aria-label"),
        b?.title,
        b?.disabled,
    ];
};

describe("before setup", () => {
    it("has no button, until linked", async () => {
        await show(1, { linked: false });
        expect(screen.queryByRole("button")).toBeNull();
        storage.saveLink(LINK);
        await button("In Anki ✓");
    });
});

describe("a bridged item", () => {
    it("shows Bunpro's and Anki's schedule", async () => {
        await show(1);
        expect(shownButton()).toEqual([
            "link",
            "Bunpro FSRS…",
            "Bunpro FSRS…",
            true,
        ]);
        await button("In Anki ✓");
        expect(shownButton()).toEqual([
            "link-off",
            "In Anki ✓",
            "In Anki ✓",
            false,
        ]);
        await click("In Anki ✓");
        expect(text()).toContain("gp1 in Anki");
        expect(text()).toContain("stage 5, next review");
        expect(text()).toContain("10 reviews, 90% correct");
        expect(text()).toContain("review, interval 10 d, due today");
        expect(text()).toContain("ease 2.50");
        expect(text()).toContain("10 reps, 1 lapses");
        expect(text()).not.toContain("estimates");
        await click("Close");
        expect(text()).not.toContain("gp1 in Anki");
        await click("In Anki ✓");
        expect(text()).toContain("gp1 in Anki");
        await click("In Anki ✓");
        expect(text()).not.toContain("gp1 in Anki");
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
            "Master+ brings it back about 8 months after it reaches Master",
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
        await button("Bridge to Anki");
        expect(shownButton()).toEqual([
            "link",
            "Bridge to Anki",
            "Bridge to Anki",
            false,
        ]);
        await click("Bridge to Anki");
        await click("Bridge to Anki");
        expect(text()).not.toContain("Bridge gp1 to Anki");
        await click("Bridge to Anki");
        expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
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

    it("says a mastered item's due day is only about right", async () => {
        await show(1, { stubbed: false });
        Object.assign(review(1), { streak: 12, next: NOW + 7000 * D });
        await click("Bridge to Anki");
        expect(text()).toContain("interval 730 d, due in about 730 d");
        expect(text()).toContain(
            "Mastered on Bunpro: it comes back in about 730 days.",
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
        await viWaitFor(() => expect(screen.queryByRole("button")).toBeNull());
    });

    it("can't bridge an item that isn't in your reviews", async () => {
        await show(1, { stubbed: false, reviewed: false });
        await button("Not in your reviews");
        expect(shownButton()).toEqual([
            "link-broken",
            "Not in your reviews",
            "Not in your reviews: add it on Bunpro first",
            true,
        ]);
    });
});

describe("a failure after the page was left", () => {
    const failed = (text: string) =>
        viWaitFor(() =>
            expect(world().notices).toEqual([
                { kind: "error", text, stats: expect.any(Array) as unknown },
            ]),
        );

    it("to bridge goes to the Log", async () => {
        await show(1, { stubbed: false });
        await click("Bridge to Anki");
        const held = holdAnki("addNote");
        world().before.addNote = () => {
            throw new Error("cannot create note");
        };
        await click("Create stub");
        await held.asked;
        cleanup();
        held.release();
        await failed(
            "gp1: not bridged. Reason: Couldn't create the stub: Anki didn't add the note.",
        );
    });

    it("to unbridge goes to the Log", async () => {
        await show(1);
        await click("In Anki ✓");
        await click("Unbridge…");
        const held = holdAnki("deleteNotes");
        world().before.deleteNotes = () => {
            throw new Error("busy");
        };
        await click("Delete stub");
        await held.asked;
        cleanup();
        held.release();
        await failed(
            "gp1: not unbridged. Reason: AnkiConnect deleteNotes: busy.",
        );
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

describe("an item changed on Bunpro's page", () => {
    const tell = (event: string, detail: unknown) =>
        document.dispatchEvent(
            new CustomEvent(event, { detail: JSON.stringify(detail) }),
        );
    const action = (body: object) =>
        tell("bunpro-fsrs:review-action", { body: JSON.stringify(body) });
    const read = (reviewIds: number[], reviewables: unknown[][] = []) =>
        tell("bunpro-fsrs:reviews-read", {
            reviewIds,
            reviewables,
            nudged: false,
        });

    it("reloads when an action names its review", async () => {
        await show(1, { stubbed: false });
        await button("Bridge to Anki");
        review(1).streak = 3;
        action({ action_type: "set_streak", review_ids: [review(1).id] });
        await click("Bridge to Anki");
        await screen.findByText(/stage 3/);
    });

    it("reloads when an action names its item", async () => {
        await show(1, { stubbed: false });
        await button("Bridge to Anki");
        review(1).streak = 3;
        action({ action_type: "reset", reviewables: [["GrammarPoint", 1]] });
        await click("Bridge to Anki");
        await screen.findByText(/stage 3/);
    });

    it("follows a review that was removed and added again", async () => {
        await show(1, { stubbed: false });
        await button("Bridge to Anki");
        const kept = review(1);
        world().reviews.clear();
        action({ action_type: "remove", review_ids: [kept.id] });
        await button("Not in your reviews");
        world().reviews.set(1, kept);
        // Pairs it can't read name no item.
        const before = world().hydrated.length;
        action({ action_type: "add", reviewables: [["Nope", 1], ["Vocab"]] });
        expect(world().hydrated).toHaveLength(before);
        action({ action_type: "add", reviewables: [["GrammarPoint", 1]] });
        await button("Bridge to Anki");
    });

    it("reloads a bridged item whose review is gone, by the stub's review ID", async () => {
        await show(1, { reviewed: false });
        await button("In Anki ✓");
        const before = world().hydrated.length;
        tell("bunpro-fsrs:review-action", { body: "not json" });
        expect(world().hydrated).toHaveLength(before);
        action({ action_type: "reset", review_ids: [10] });
        await viWaitFor(() =>
            expect(world().hydrated.length).toBeGreaterThan(before),
        );
    });

    it("reloads a bridged item when the page read its review or item", async () => {
        await show(1);
        await button("In Anki ✓");
        review(1).streak = 3;
        read([review(1).id]);
        await click("In Anki ✓");
        await screen.findByText(/stage 3/);
        review(1).streak = 4;
        read([], [["GrammarPoint", 1]]);
        await screen.findByText(/stage 4/);
    });

    it("keeps the confirmation open when the page read the item unchanged", async () => {
        await show(1, { stubbed: false });
        await click("Bridge to Anki");
        const before = world().hydrated.length;
        read([review(1).id]);
        await viWaitFor(() =>
            expect(world().hydrated.length).toBeGreaterThan(before),
        );
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(text()).toContain("Bridge gp1 to Anki");
        expect(text()).not.toContain("Changed on Bunpro");
    });

    it("keeps confirming, with the new plan, when the page changed the stage", async () => {
        await show(1, { stubbed: false });
        await click("Bridge to Anki");
        review(1).streak = 3;
        action({ action_type: "set_streak", review_ids: [review(1).id] });
        await screen.findByText(
            "Changed on Bunpro since you opened this: stage 5 → 3. Check the new plan below.",
        );
        expect(text()).toContain("Bridge gp1 to Anki");
        expect(text()).toContain("stage 3");
    });

    it("keeps a bridged item's stats view when the page read the item", async () => {
        await show(1);
        await click("In Anki ✓");
        review(1).streak = 3;
        read([review(1).id]);
        await screen.findByText(/stage 3/);
        expect(text()).toContain("gp1 in Anki");
        await click("Unbridge…");
        read([review(1).id]);
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(text()).toContain("Delete stub");
    });

    it("leaves a stub being created or deleted alone when a reload finishes", async () => {
        await show(1, { stubbed: false });
        await click("Bridge to Anki");
        // The page's read starts a reload; the user confirms before it ends.
        atHydrate(1, () => fireEvent.click(screen.getByText("Create stub")));
        let shown: unknown[] = [];
        world().before.addNote = () => {
            shown = shownButton();
        };
        read([review(1).id]);
        await button("In Anki ✓");
        expect(shown).toEqual([
            "link",
            "Creating stub…",
            "Creating stub…",
            true,
        ]);
        expect(world().stubs.size).toBe(1);

        await click("In Anki ✓");
        await click("Unbridge…");
        atHydrate(1, () => fireEvent.click(screen.getByText("Delete stub")));
        world().before.deleteNotes = () => {
            shown = shownButton();
        };
        read([review(1).id]);
        await button("Bridge to Anki");
        expect(shown).toEqual([
            "link-off",
            "Deleting stub…",
            "Deleting stub…",
            true,
        ]);
    });

    it("ignores changes to other items, and while it isn't showing the item", async () => {
        await show(1, { stubbed: false });
        await button("Bridge to Anki");
        const before = world().hydrated.length;
        action({ action_type: "reset", review_ids: [999] });
        action({ action_type: "reset" });
        read([999], [["GrammarPoint", 2]]);
        expect(world().hydrated).toHaveLength(before);

        world().failPaths.set("/reviews/hydrate_reviewables", 503);
        read([review(1).id]);
        await screen.findByText(/503/);
        const failed = world().hydrated.length;
        read([review(1).id]);
        expect(world().hydrated).toHaveLength(failed);
    });
});

describe("bridging reads the item again", () => {
    it("creates the stub when nothing changed", async () => {
        await show(1, { stubbed: false });
        await click("Bridge to Anki");
        const before = world().hydrated.length;
        await click("Create stub");
        await button("In Anki ✓");
        expect(world().hydrated.length).toBeGreaterThan(before);
        expect(stub(1).queue).toBe(2);
    });

    it("asks again when the stage changed, then creates from the new plan", async () => {
        await show(1, { stubbed: false });
        await click("Bridge to Anki");
        expect(text()).not.toContain("Changed on Bunpro");
        review(1).streak = 3;
        await click("Create stub");
        const note = await screen.findByText(
            /Changed on Bunpro since you opened this: stage 5 → 3/,
        );
        expect(note.className).toBe("note");
        expect(text()).toContain("stage 3");
        expect(world().stubs.has(100)).toBe(false);
        await click("Create stub");
        await button("In Anki ✓");
        expect(stub(1).queue).toBe(2);
    });

    it("asks again when only the next review changed", async () => {
        await show(1, { stubbed: false });
        await click("Bridge to Anki");
        review(1).next = NOW + 5 * D;
        await click("Create stub");
        await screen.findByText(
            "Changed on Bunpro since you opened this: its next review moved. Check the new plan below.",
        );
        expect(world().stubs.has(100)).toBe(false);
        expect(text()).toContain("due in 5 d");
    });

    it("says so when the item was removed from reviews meanwhile", async () => {
        await show(1, { stubbed: false });
        await click("Bridge to Anki");
        world().reviews.clear();
        await click("Create stub");
        await button("Not in your reviews");
        expect(world().stubs.has(100)).toBe(false);
    });

    it("shows a failed read", async () => {
        await show(1, { stubbed: false });
        await click("Bridge to Anki");
        world().failPaths.set("/reviews/hydrate_reviewables", 503);
        await click("Create stub");
        expect(await screen.findByText(/503/)).toBeTruthy();
    });
});

describe("an item Bunpro schedules with its own FSRS", () => {
    const label = "Scheduled by Bunpro's FSRS";
    const action = (body: object) =>
        document.dispatchEvent(
            new CustomEvent("bunpro-fsrs:review-action", {
                detail: JSON.stringify({ body: JSON.stringify(body) }),
            }),
        );
    /** Shows item 1 and switches it to FSRS once the panel has loaded (until then it ignores the page's changes). */
    const switched = async (stubbed: boolean) => {
        await show(1, { stubbed });
        await button(stubbed ? "In Anki ✓" : "Bridge to Anki");
        review(1).fsrs = true;
    };

    it("can't be bridged", async () => {
        await show(1, { stubbed: false });
        await button("Bridge to Anki");
        cleanup();
        review(1).fsrs = true;
        const { Bridge } = await import("@/ui/Bridge");
        render(h(Bridge, { type: "GrammarPoint", slug: "s1" }));
        await button(label);
        expect(shownButton()).toEqual([
            "link-broken",
            label,
            "Bunpro schedules this item with its own FSRS, so it can't be bridged",
            true,
        ]);
    });

    it.each([
        ["review", { review_ids: [10] }],
        ["item", { reviewables: [["GrammarPoint", 1]] }],
    ])("follows a change on the page naming its %s", async (_, named) => {
        await switched(false);
        action({ action_type: "reset", ...named });
        await button(label);
        review(1).fsrs = false;
        action({ action_type: "reset", ...named });
        await button("Bridge to Anki");
    });

    it("makes no stub if it switched after the panel was read", async () => {
        await show(1, { stubbed: false });
        await click("Bridge to Anki");
        review(1).fsrs = true;
        await click("Create stub");
        await button(label);
        expect(world().stubs.has(100)).toBe(false);
    });

    it("is told in a bridged item's stats, and can be unbridged", async () => {
        await switched(true);
        action({ action_type: "reset", review_ids: [10] });
        await click("In Anki ✓");
        const error = await screen.findByText(
            "Bunpro schedules this item with its own FSRS now, so the script no longer moves it. Unbridge it.",
        );
        expect(error.className).toBe("error");
        await click("Unbridge…");
        await click("Delete stub");
        await button(label);
        expect(world().stubs.size).toBe(0);
    });
});
