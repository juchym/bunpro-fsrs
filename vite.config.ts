import { resolve } from "node:path";

import { defineConfig } from "vite";
import preact from "@preact/preset-vite";
import monkey from "vite-plugin-monkey";

import pkg from "./package.json" with { type: "json" };

const RELEASE =
    "https://github.com/juchym/bunpro-fsrs/releases/latest/download";

export default defineConfig({
    plugins: [
        preact(),
        monkey({
            entry: "src/main.ts",
            userscript: {
                name: "Bunpro FSRS",
                namespace: "https://github.com/juchym",
                author: pkg.author,
                description: pkg.description,
                updateURL: `${RELEASE}/bunpro-fsrs.meta.js`,
                downloadURL: `${RELEASE}/bunpro-fsrs.user.js`,
                // Bunpro routes client-side, so match the whole site and let
                // each feature activate when its page elements appear.
                match: ["https://bunpro.jp/*"],
                // AnkiConnect, and Bunpro's API (see src/http.ts)
                connect: ["127.0.0.1", "localhost", "api.bunpro.jp"],
                // The fetch wrapper must be in place before Bunpro's app loads.
                "run-at": "document-start",
            },
            build: {
                fileName: "bunpro-fsrs.user.js",
                metaFileName: true,
            },
        }),
    ],
    build: {
        // Of all comments, only the icons' licence notice (`/*!`) stays.
        rolldownOptions: {
            output: {
                comments: { legal: true, annotation: false, jsdoc: false },
            },
        },
    },
    resolve: {
        alias: {
            "@": resolve(import.meta.dirname, "src"),
        },
    },
    optimizeDeps: {
        // The dev client has the GM-functions key (a hash of the userscript
        // header) baked in, and Vite serves it as immutable under a version
        // hash that ignores the header: after a header change the browser
        // kept a stale copy. `pnpm dev` runs `vite --force`, which gives
        // dependencies a new version hash on every start.
        exclude: ["vite-plugin-monkey"],
    },
});
