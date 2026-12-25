import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { defineConfig } from "vitest/config";

const root = resolve(import.meta.dirname, "..");

// BUNPRO_TOKEN may be kept here (ignored by git). Whether it's there is
// checked by the run itself: knip loads this file without one.
const env = resolve(root, ".env");
if (existsSync(env)) process.loadEnvFile(env);

/** `pnpm test:bunpro`: the script's read requests against the real Bunpro. */
export default defineConfig({
    root,
    resolve: {
        alias: {
            $: resolve(root, "test/live/gm.ts"),
            "@": resolve(root, "src"),
        },
    },
    test: {
        include: ["test/live/**/*.live.ts"],
        environment: "node",
        // Bunpro is asked once, one thing at a time.
        retry: 0,
        fileParallelism: false,
        testTimeout: 60_000,
        hookTimeout: 60_000,
    },
});
