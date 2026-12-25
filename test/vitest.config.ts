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
        // A busy machine is slow, not wrong: the 5 s default fails tests there.
        testTimeout: 20_000,
        hookTimeout: 20_000,
        // `pnpm coverage`: which lines and branches no test runs.
        coverage: {
            provider: "v8",
            include: ["src/**/*.{ts,tsx}"],
            reporter: ["text-summary", "text", "html"],
            reportsDirectory: "coverage",
            // Every line and branch: a gap fails the run.
            thresholds: { 100: true },
        },
    },
});
