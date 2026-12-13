// The project's ESLint config (the root eslint.config.js re-exports it). It
// lives here so its imports resolve to this package's dependencies, where
// typescript-eslint finds TypeScript 6.0 instead of the project's TypeScript 7.
import { fileURLToPath } from "node:url";

import preact from "eslint-config-preact";
import tseslint from "typescript-eslint";

const root = fileURLToPath(new URL("../..", import.meta.url));

export default tseslint.config(
    { ignores: ["dist/", "**/node_modules/"] },
    ...preact,
    {
        files: ["**/*.{ts,tsx}"],
        extends: [tseslint.configs.recommendedTypeChecked],
        languageOptions: {
            parserOptions: { projectService: true, tsconfigRootDir: root },
        },
        rules: {
            // eslint-config-preact's options, on the TypeScript-aware rule.
            "no-unused-vars": "off",
            "@typescript-eslint/no-unused-vars": [
                "error",
                { args: "after-used", ignoreRestSiblings: true },
            ],
            // Checks that can never be true or false: dead code or a wrong type.
            "@typescript-eslint/no-unnecessary-condition": "error",
            // Every state of a union handled, so new states can't be forgotten.
            "@typescript-eslint/switch-exhaustiveness-check": "error",
        },
    },
);
