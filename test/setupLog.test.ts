// @vitest-environment happy-dom
/** Settings → Log while no deck is linked, or one is set up again. */
import {
    cleanup,
    fireEvent,
    render,
    screen,
    waitFor,
} from "@testing-library/preact";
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

import { resetWorld } from "./fakes/world";

// The real notify: what linking and unlinking log is shown.
vi.unmock("@/ui/notice");

const LINK = {
    deckId: 1,
    deckName: "Bunpro",
    noteTypeId: 2,
    noteTypeName: "Bunpro stub",
    linkedAt: "2026-12-11T00:00:00.000Z",
    bunproUserId: 1,
    bunproUsername: "user1",
};

let storage: typeof import("@/storage");

// The first load of everything it imports, in a busy run, is slow.
beforeAll(async () => {
    await import("@/ui/Settings");
}, 60_000);

beforeEach(async () => {
    resetWorld();
    vi.resetModules();
    vi.spyOn(console, "info").mockImplementation(() => {});
    storage = await import("@/storage");
});
afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
});

async function open(tab?: "notifications") {
    const { Settings } = await import("@/ui/Settings");
    render(h(Settings, { onClose: () => {}, ...(tab ? { tab } : {}) }));
}

const click = async (name: string) => {
    fireEvent.click(await screen.findByRole("button", { name }));
};
const tabs = () => screen.getAllByRole("tab").map((tab) => tab.textContent);
const selected = () => screen.getByRole("tab", { selected: true }).textContent;
const openTab = (name: RegExp) =>
    fireEvent.click(screen.getByRole("tab", { name }));
const see = (text: string) => screen.findByText(text);
const THREE = ["Create new", "Link existing", "Log"];

describe("the Log while setting up", () => {
    it("is the third tab, there though empty, and not opened first", async () => {
        await open();
        expect(tabs()).toEqual(THREE);
        expect(selected()).toBe("Create new");
        openTab(/^Log/);
        await see("Nothing logged yet.");
        // Not setting up's flex box: the toolbar stays as in the linked Settings.
        expect(document.querySelector(".tab-body")?.className).toBe("tab-body");
        expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
        openTab(/^Link existing/);
        expect(document.querySelector(".tab-body")?.className).toBe(
            "tab-body setup",
        );
    });

    it("counts the unread, which opening it reads", async () => {
        storage.addNotification("warn", "Hm");
        storage.addNotification("error", "Oh");
        await open();
        await waitFor(() => {
            expect(tabs()).toEqual(["Create new", "Link existing", "Log2"]);
        });
        openTab(/^Log/);
        await see("Hm");
        await waitFor(() => expect(tabs()).toEqual(THREE));
    });

    it("is opened on when asked for, as with unread warnings", async () => {
        storage.addNotification("warn", "Hm");
        await open("notifications");
        expect(selected()).toMatch(/^Log/);
        await see("Hm");
    });

    it("has the way back when setting up again, which starts on Create new", async () => {
        storage.saveLink(LINK, { quiet: true });
        await open("notifications");
        openTab(/^General/);
        await click("Set up again");
        expect(tabs()).toEqual(THREE);
        expect(selected()).toBe("Create new");
        openTab(/^Log/);
        await see("Nothing logged yet.");
        await click("Cancel");
        await screen.findByRole("tab", { name: "General" });
        expect(selected()).toBe("Log");
    });

    it("shows the unlinking just done, after starting on Create new", async () => {
        storage.saveLink(LINK, { quiet: true });
        await open("notifications");
        openTab(/^General/);
        await click("Unlink…");
        await click("Unlink");
        await screen.findByRole("tab", { name: "Create new" });
        expect(selected()).toBe("Create new");
        openTab(/^Log/);
        await see("Unlinked from Anki deck did:1. Its stubs stay in Anki.");
    });
});
