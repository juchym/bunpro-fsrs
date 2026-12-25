import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { defineConfig } from "vitest/config";

const root = resolve(import.meta.dirname, "..");

// Set up like vitest.live.config.ts, not imported from it: Node wants the
// ".ts" in such an import and tsc refuses it.
const env = resolve(root, ".env");
if (existsSync(env)) process.loadEnvFile(env);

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
        // A timed out scenario would go on writing while the restore runs: each
        // request has its own minute, and these are longer than all of them.
        testTimeout: 30 * 60_000,
        hookTimeout: 15 * 60_000,
    },
});
