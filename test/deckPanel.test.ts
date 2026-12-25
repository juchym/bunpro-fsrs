// @vitest-environment happy-dom
/** The panel on deck pages: bridging a deck's started items, or unbridging the deck. */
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

import { holdAnki, resetWorld, review, setup, world } from "./fakes/world";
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
    await import("@/ui/DeckBridge");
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

const gp = (id: number) => ({
    type: "GrammarPoint",
    id,
    title: `gp${id}`,
    slug: `s${id}`,
});

/**
 * Deck N5: gp1–gp4 in two units (gp2 in both). Reviews for gp1–gp3; stubs for
 * those in `stubbed`.
 */
async function show({ linked = true, stubbed = [1] as number[] } = {}) {
    const w = world();
    setup([1, 2, 3].map((n) => ({ gp: n, next: NOW + 2 * D })));
    for (const [card, s] of w.stubs)
        if (!stubbed.includes(s.gp)) w.stubs.delete(card);
    w.bunproDecks["N5"] = {
        title: "JLPT N5",
        units: [
            { id: 1, items: [gp(1), gp(2)] },
            { id: 2, items: [gp(2), gp(3), gp(4)] },
        ],
        total: 5,
    };
    if (linked) storage.saveLink(LINK, { quiet: true });
    const { DeckBridge } = await import("@/ui/DeckBridge");
    render(h(DeckBridge, { code: "N5" }));
}

const button = (name: string | RegExp) => screen.findByRole("button", { name });
const click = async (name: string | RegExp) => {
    fireEvent.click(await button(name));
};
const text = () => document.body.textContent;
/** The row button: its icon, label, words and whether it can be clicked. */
const shownButton = () => {
    const b = screen.getAllByRole<HTMLButtonElement>("button").at(0);
    return [
        /lucide-(link[a-z-]*)/.exec(
            b?.querySelector("svg")?.getAttribute("class") ?? "",
        )?.[1],
        b?.getAttribute("aria-label"),
        b?.textContent,
        b?.disabled,
    ];
};
/** The summary table's rows, "Items 4". */
const rows = () =>
    [...document.querySelectorAll("tr")].map((r) => r.textContent);

describe("before setup", () => {
    it("has no button, until linked", async () => {
        await show({ linked: false });
        expect(screen.queryByRole("button")).toBeNull();
        storage.saveLink(LINK);
        await button("Bridge deck to Anki");
        expect(shownButton()).toEqual([
            "link",
            "Bridge deck to Anki",
            "",
            false,
        ]);
    });
});

describe("bridging a deck", () => {
    it("counts the deck's items, then bridges the started ones without a stub", async () => {
        await show();
        await click("Bridge deck to Anki");
        expect(screen.getByRole("button").textContent).toMatch(/^Reading/);
        await button("Bridge 2 items");
        expect(text()).toContain("Bridge JLPT N5 to Anki");
        expect(rows()).toEqual([
            "Items4",
            "In your reviews3",
            "In Anki1",
            "To bridge2",
        ]);
        expect(text()).toContain("Deck: Bunpro.");
        expect(text()).not.toContain("mastered");
        expect(text()).not.toContain("own FSRS");
        await click("Bridge 2 items");
        await screen.findByText("Bridged 2 items.");
        expect(text()).not.toContain("failed");
        expect(world().stubs.size).toBe(3);
        await click("Close");
        expect(screen.getAllByRole("button")).toHaveLength(1);
        expect(text()).not.toContain("Bridged 2 items.");
    });

    it("plans each stub's interval with its type's SRS interval modifier", async () => {
        world().modifiers = { grammar: 2 };
        await show();
        await click("Bridge deck to Anki");
        await button("Bridge 2 items");
        await click("Bridge 2 items");
        await screen.findByText("Bridged 2 items.");
        const ivls = [...world().stubs.values()].map((s) => s.goodIvl);
        expect(ivls.filter((ivl) => ivl === 8)).toHaveLength(2);
    });

    it("says which were bridged since it read the deck", async () => {
        await show();
        await click("Bridge deck to Anki");
        await button("Bridge 2 items");
        setup([{ gp: 2, next: NOW + 2 * D }]);
        await click("Bridge 2 items");
        await screen.findByText("Bridged 1 item. 1 was already bridged.");
    });

    it("lists the stubs that failed, and notes mastered items", async () => {
        await show();
        review(2).streak = 12;
        world().before.addNote = () => {
            throw new Error("cannot create note");
        };
        await click("Bridge deck to Anki");
        await button("Bridge 2 items");
        expect(
            await screen.findByText(
                "1 mastered: they come back in about 730 days.",
            ),
        ).toBeTruthy();
        await click("Bridge 2 items");
        await screen.findByText("Bridged 1 item.");
        expect(text()).toContain("1 failed");
        expect(text()).toContain("gp2: Anki didn't add the note");
    });

    it("leaves out items Bunpro schedules with its own FSRS, and counts them", async () => {
        await show();
        review(1).fsrs = true;
        review(2).fsrs = true;
        await click("Bridge deck to Anki");
        await button("Bridge 1 item");
        // gp1 has a stub already: it counts as one, not as left out.
        expect(rows()).toContain("In your reviews3");
        expect(rows()).toContain("In Anki1");
        expect(text()).toContain(
            "1 scheduled by Bunpro's own FSRS: not bridged.",
        );
        await click("Bridge 1 item");
        await screen.findByText("Bridged 1 item.");
        expect([...world().stubs.values()].map((s) => s.gp)).toEqual([1, 3]);
    });

    it("has nothing to bridge when all started items are Bunpro's", async () => {
        await show({ stubbed: [] });
        for (const n of [1, 2, 3]) review(n).fsrs = true;
        await click("Bridge deck to Anki");
        await button("Nothing to bridge");
        expect(text()).toContain("3 scheduled by Bunpro's own FSRS");
    });

    it("has nothing to bridge once all started items are in Anki", async () => {
        await show({ stubbed: [1, 2, 3] });
        await click("Bridge deck to Anki");
        const nothing = await button("Nothing to bridge");
        expect((nothing as HTMLButtonElement).disabled).toBe(true);
        expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
        await click("Close");
        expect(screen.getAllByRole("button")).toHaveLength(1);
    });

    it("closes the panel on a click on its button, and checks again on the next", async () => {
        await show();
        await click("Bridge deck to Anki");
        await button("Bridge 2 items");
        await click("Bridge deck to Anki");
        expect(screen.getAllByRole("button")).toHaveLength(1);
        await click("Bridge deck to Anki");
        expect(shownButton()).toEqual([
            "link",
            "Reading the deck…",
            "Reading the deck…",
            true,
        ]);
        await button("Bridge 2 items");
    });

    it("shows the count beside the icon while bridging", async () => {
        await show();
        let shown: unknown[] = [];
        world().before.addNote = () => {
            shown = shownButton();
        };
        await click("Bridge deck to Anki");
        await click("Bridge 2 items");
        await screen.findByText("Bridged 2 items.");
        expect(shown).toEqual([
            "link",
            expect.stringMatching(/^Bridging \d of 2…$/),
            expect.stringMatching(/^Bridging \d of 2…$/),
            true,
        ]);
    });

    it("shows a failed bridge, and asks to set up if unlinked meanwhile", async () => {
        await show();
        world().before.cardsInfo = () => {
            throw new Error("collection closed");
        };
        await click("Bridge deck to Anki");
        await click("Bridge 2 items");
        expect(await screen.findByText(/collection closed/)).toBeTruthy();
        await click("Try again");
        world().gm.delete("ankiLink"); // unlinked in another tab
        await click("Bridge 2 items");
        expect(settings.opened).toBe(1);
        await click("Close");
        await viWaitFor(() => expect(screen.queryByRole("button")).toBeNull());
    });

    it("opens Settings if unlinked since the button showed", async () => {
        await show();
        await button("Bridge deck to Anki");
        world().gm.delete("ankiLink"); // unlinked in another tab
        await click("Bridge deck to Anki");
        expect(settings.opened).toBe(1);
    });

    it("starts over when the link changes", async () => {
        await show();
        await click("Bridge deck to Anki");
        await button("Bridge 2 items");
        storage.saveLink(LINK);
        await viWaitFor(() =>
            expect(screen.getAllByRole("button")).toHaveLength(1),
        );
    });
});

describe("unbridging a deck", () => {
    it("deletes the deck's stubs after asking", async () => {
        await show({ stubbed: [1, 2] });
        await click("Bridge deck to Anki");
        await click("Unbridge…");
        expect(text()).toContain("Unbridge JLPT N5");
        expect(text()).toContain("Deletes 2 stubs and their review history.");
        await click("Cancel");
        await click("Unbridge…");
        let shown: unknown[] = [];
        world().before.deleteNotes = () => {
            shown = shownButton();
        };
        await click("Delete 2 stubs");
        await screen.findByText("Unbridged 2 items.");
        expect(shown).toEqual([
            "link-off",
            "Deleting 2 stubs…",
            "Deleting 2 stubs…",
            true,
        ]);
        expect(world().stubs.size).toBe(0);
    });

    it("says its for one stub, and shows a failure", async () => {
        await show();
        world().before.deleteNotes = () => {
            throw new Error("busy");
        };
        await click("Bridge deck to Anki");
        await click("Unbridge…");
        expect(text()).toContain("Deletes 1 stub and its review history.");
        await click("Delete 1 stub");
        expect(await screen.findByText(/busy/)).toBeTruthy();
    });
});

describe("results after the page was left", () => {
    const logged = (kind: string, text: string) =>
        viWaitFor(() =>
            expect(world().notices).toEqual([
                { kind, text, stats: expect.any(Array) as unknown },
            ]),
        );

    it("of bridging go to the Log", async () => {
        await show();
        await click("Bridge deck to Anki");
        await button("Bridge 2 items");
        const held = holdAnki("addNote");
        await click("Bridge 2 items");
        await held.asked;
        cleanup();
        held.release();
        await logged("ok", "JLPT N5: bridged 2 items.");
    });

    it("of a failed unbridge go to the Log", async () => {
        await show();
        await click("Bridge deck to Anki");
        await click("Unbridge…");
        const held = holdAnki("deleteNotes");
        world().before.deleteNotes = () => {
            throw new Error("busy");
        };
        await click("Delete 1 stub");
        await held.asked;
        cleanup();
        held.release();
        await logged(
            "error",
            "JLPT N5: not unbridged. Reason: AnkiConnect deleteNotes: busy.",
        );
    });
});

describe("failures", () => {
    it("refuses another Bunpro account's deck", async () => {
        world().userId = 2;
        await show();
        await click("Bridge deck to Anki");
        expect(await screen.findByText(/user1/)).toBeTruthy();
    });

    it("shows a deck Bunpro can't give", async () => {
        world().failPaths.set("/decks/N5", 500);
        await show();
        await click("Bridge deck to Anki");
        expect(await screen.findByText(/500/)).toBeTruthy();
        await click("Close");
        expect(screen.queryByText(/500/)).toBeNull();
        expect(shownButton()).toEqual([
            "link-broken",
            "Bridge error",
            "",
            false,
        ]);
        await click("Bridge error");
        expect(await screen.findByText(/500/)).toBeTruthy();
        world().failPaths.clear();
        await click("Try again");
        await button("Bridge 2 items");
    });
});
