import { resolve } from "node:path";

import { defineConfig } from "vitest/config";

const root = resolve(import.meta.dirname, "..");

/** `pnpm test:anki`: scenarios against a real, throwaway Anki (and the fake). */
export default defineConfig({
    root,
    resolve: {
        alias: {
            $: resolve(root, "test/fakes/gm.ts"),
            "@": resolve(root, "src"),
        },
    },
    test: {
        include: ["test/anki/**/*.contract.ts"],
        globalSetup: ["test/anki/globalSetup.ts"],
        environment: "node",
        // The script's flows need the cookie, the notices and a document.
        setupFiles: ["test/fakes/browser.ts"],
        // One Anki and one collection: scenarios take turns.
        fileParallelism: false,
        testTimeout: 30_000,
        hookTimeout: 90_000,
    },
});
