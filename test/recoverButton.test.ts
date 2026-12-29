// @vitest-environment happy-dom
/** The Recover button on Settings → Log's entries. */
import { cleanup, fireEvent, render, screen } from "@testing-library/preact";
import { h } from "preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { D, DAY0, resetWorld, setup, world } from "./fakes/world";
import { load } from "./load";
import { viWaitFor } from "./waitFor";

// The real notices: the log entries are what is recovered from.
vi.unmock("@/ui/notice");

const NOW = new Date(2026, 11, 13, 10, 0).getTime();

beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    vi.spyOn(console, "info").mockImplementation(() => {});
    resetWorld();
    const t = await load();
    setup([
        {
            gp: 20,
            studied: 11,
            acc: 90,
            counts: "10/1",
            due: DAY0 + 3,
            next: NOW + D,
        },
    ]);
    t.saveExperiments({ ...t.loadExperiments(), older: false });
    await t.full();
    const { Notifications } = await import("@/ui/Notifications");
    render(h(Notifications, {}));
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
});

const shownButton = () =>
    screen.findByRole<HTMLButtonElement>("button", { name: "Recover" });
const button = () =>
    screen.queryByRole<HTMLButtonElement>("button", { name: "Recover" });

/** Matches an entry by its whole text: its title is a link of its own. */
const entryText = (pattern: RegExp) => (_: string, element: Element | null) =>
    element?.className === "text" && pattern.test(element.textContent);

describe("the log's Recover button", () => {
    it("is disabled while it runs, and leaves the entry without it", async () => {
        const shown = await shownButton();

        fireEvent.click(shown);

        await viWaitFor(() => expect(shown.disabled).toBe(true));
        await viWaitFor(() => expect(button()).toBeNull());
        expect(
            screen.getByText(entryText(/^gp20: 1 answer not sent /)),
        ).toBeTruthy();
        await screen.findByText(
            entryText(/^gp20: Good sent .* recovered from the Log\.$/),
        );
        expect(world().anki).toContain("answer 2000 3");
    });

    it("can be pressed again after it failed", async () => {
        world().failPaths.set("/reviews/hydrate_reviewables", 500);
        const shown = await shownButton();

        fireEvent.click(shown);

        await screen.findByText(entryText(/^gp20: not recovered\. Reason: /));
        await viWaitFor(() => expect(button()?.disabled).toBe(false));
    });
});
