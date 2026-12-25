import { resolve } from "node:path";

import { defineConfig } from "vitest/config";

const root = resolve(import.meta.dirname, "..");

/** `pnpm test:browser`: the built userscript in a real, throwaway browser. */
export default defineConfig({
    root,
    resolve: {
        alias: {
            $: resolve(root, "test/fakes/gm.ts"),
            "@": resolve(root, "src"),
        },
    },
    test: {
        include: ["test/browser/**/*.browser.ts"],
        globalSetup: ["test/browser/globalSetup.ts"],
        environment: "node",
        // One browser at a time, and a failure shows as it is.
        fileParallelism: false,
        retry: 0,
        testTimeout: 40_000,
        hookTimeout: 60_000,
    },
});
