import { vi } from "vitest";

/** `vi.waitFor` with longer than its 1 s default, which a busy machine needs. */
export const viWaitFor = <T>(check: () => T) =>
    vi.waitFor(check, { timeout: 5000 });
