// The script's layers, checked by `pnpm depcruise`. dependency-cruiser parses
// with TypeScript 6.0 (see pnpm-workspace.yaml): the project's 7.0 has no JS API.
//
//   bunpro/  Bunpro's API and page: the bottom layer
//   anki/    AnkiConnect and the stubs, on top of bunpro/
//   bridge/  syncing and forwarding answers, on top of both
//   ui/      panels and Settings, on top of all three
//   src/*.ts shared helpers (http, schema, storage, util)
module.exports = {
    forbidden: [
        {
            name: "no-circular",
            severity: "error",
            from: {},
            to: { circular: true },
        },
        {
            name: "bunpro-is-the-bottom-layer",
            comment:
                "bunpro/ talks to Bunpro only; it knows nothing of Anki, syncing or the UI.",
            severity: "error",
            from: { path: "^src/bunpro/" },
            to: { path: "^src/(anki|bridge|ui)/" },
        },
        {
            name: "anki-below-bridge-and-ui",
            severity: "error",
            from: { path: "^src/anki/" },
            to: { path: "^src/(bridge|ui)/" },
        },
        {
            name: "bridge-uses-only-notices-and-page-helpers",
            comment:
                "Syncing may show notices and watch the URL, but never reaches into panels or Settings.",
            severity: "error",
            from: { path: "^src/bridge/" },
            to: { path: "^src/ui/", pathNot: "^src/ui/(notice|page)\\.ts$" },
        },
        {
            name: "shared-helpers-stay-shared",
            severity: "error",
            from: { path: "^src/[^/]+\\.tsx?$", pathNot: "^src/main\\.ts$" },
            to: { path: "^src/(anki|bridge|ui)/" },
        },
        {
            name: "src-never-imports-tests",
            severity: "error",
            from: { path: "^src/" },
            to: { path: "^test/" },
        },
        {
            name: "tampermonkey-behind-three-files",
            comment:
                "Tampermonkey's API (`$`) only in storage.ts (how settings persist), http.ts (requests) and main.ts (the menu): the rest of the script doesn't know it's a userscript.",
            severity: "error",
            from: { pathNot: "^src/(storage|http|main)\\.ts$|^test/" },
            to: { path: "^\\$$" },
        },
        {
            name: "not-to-unresolvable",
            comment:
                "`$` is vite-plugin-monkey's GM module, provided at build time.",
            severity: "error",
            from: {},
            to: { couldNotResolve: true, pathNot: "^\\$$" },
        },
    ],
    options: {
        doNotFollow: { path: "node_modules" },
        tsConfig: { fileName: "tsconfig.json" },
        tsPreCompilationDeps: true,
        enhancedResolveOptions: {
            extensions: [".ts", ".tsx", ".js"],
        },
    },
};
