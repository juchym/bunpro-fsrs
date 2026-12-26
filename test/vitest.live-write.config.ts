import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { defineConfig } from "vitest/config";

const root = resolve(import.meta.dirname, "..");

// Set up like vitest.live.config.ts, not imported from it: Node wants the
// ".ts" in such an import and tsc refuses it.
const env = resolve(root, ".env");
if (existsSync(env)) process.loadEnvFile(env);

// The worst one request can take (test/live/gm.ts): 2 s for its slot, then 4
// sends of up to a minute each, with 3 waits of a minute after a 429.
const REQUEST_MS = 2000 + 7 * 60_000;

/** `pnpm test:bunpro:write`: CHANGES the whitelisted items on the real Bunpro. */
export default defineConfig({
    root,
    resolve: {
        alias: {
            $: resolve(root, "test/live/gm.ts"),
            "@": resolve(root, "src"),
        },
    },
    test: {
        include: ["test/live/**/*.write.ts"],
        environment: "node",
        // Vitest hides what passing tests print when an AI agent runs it: here
        // that is how the items were, needed if the run is killed.
        reporters: ["verbose"],
        // Bunpro is asked once, one thing at a time.
        retry: 0,
        fileParallelism: false,
        // The scenarios build on each other.
        bail: 1,
        // A timed out scenario would go on writing while the restore runs, so
        // these outlast every request at its worst. With two items the longest
        // scenario makes 36 (4 more per further item), the restore 6 (3 per
        // item): room for five.
        testTimeout: 50 * REQUEST_MS,
        hookTimeout: 15 * REQUEST_MS,
    },
});
