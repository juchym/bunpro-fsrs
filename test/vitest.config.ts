import { resolve } from "node:path";

import { defineConfig } from "vitest/config";

const root = resolve(import.meta.dirname, "..");

export default defineConfig({
    root,
    resolve: {
        alias: {
            $: resolve(root, "test/fakes/gm.ts"),
            "@": resolve(root, "src"),
        },
    },
    test: {
        include: ["test/**/*.test.ts"],
        setupFiles: ["test/fakes/browser.ts"],
        environment: "node",
    },
});
