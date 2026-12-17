/** Loads the script's modules afresh (a new page load), linked to the fake Anki. */
import { vi } from "vitest";

import { queueJustRead, world } from "./fakes/world";

const LINK = {
    deckId: 1,
    deckName: "Bunpro",
    noteTypeId: 2,
    noteTypeName: "Bunpro stub",
    linkedAt: "2026-12-11T00:00:00.000Z",
    bunproUserId: 1,
    bunproUsername: "user1",
};

export async function load() {
    vi.resetModules();
    const [sync, forward, inflight, storage, autoBridge, queue] =
        await Promise.all([
            import("@/bridge/syncDue"),
            import("@/bridge/forward"),
            import("@/bridge/inflight"),
            import("@/storage"),
            import("@/bridge/autoBridge"),
            import("@/queueDb"),
        ]);
    if (!storage.loadLink()) storage.saveLink(LINK, { quiet: true });
    const full = () => sync.syncDue({ manual: true, quiet: true });
    /**
     * An automatic run within the hour after a full check, the review queue
     * just read: a quick check.
     */
    const quick = () => {
        world().gm.set("syncLastFull", Date.now());
        queueJustRead();
        return sync.syncDue({ quiet: true });
    };
    /** Sends waiting answers, as each sync does first, and waits for them. */
    const settled = () => forward.afterAnswers(async () => {});
    return {
        ...sync,
        ...forward,
        ...inflight,
        ...storage,
        ...autoBridge,
        ...queue,
        full,
        quick,
        settled,
    };
}

export const texts = (reports: { text: string }[]) =>
    reports.map((r) => r.text).join(" | ");
