# Contributing

## Commands

```sh
pnpm install
pnpm dev           # serves the script; install the dev URL it prints in Tampermonkey
pnpm build         # dist/bunpro-fsrs.user.js
pnpm verify        # typecheck, lint, knip, depcruise, coverage, format check and build
pnpm test          # Vitest, against a simulated Bunpro and Anki
pnpm coverage      # the same; fails unless every line and branch runs (coverage/index.html)
pnpm mutate        # Stryker: which code changes no test notices (reports/mutation/)
pnpm knip          # unused files, exports and dependencies
pnpm depcruise     # the layers: bunpro/ < anki/ < bridge/ < ui/, no cycles
pnpm format:write  # Prettier
```

After a change to the userscript header (`@connect`, `@grant`, …), restart `pnpm dev`, reinstall the
dev script from its URL and reload the page: the dev loader passes the GM functions under a key hashed
from the header. In Firefox and Zen, allow bunpro.jp to access local apps when asked, as the code is
loaded from `127.0.0.1:5173`.

ESLint and dependency-cruiser need TypeScript's JS API (< 6.1), which the project's native
TypeScript 7 doesn't have. `pnpm-workspace.yaml` gives them a TypeScript 6.0 of their own.

## Tests

The rules the script must keep are in [docs/invariants.md](docs/invariants.md); the code and the tests
follow them.

`pnpm test` runs the script's own code, request layer included, against an in-memory Bunpro,
AnkiConnect and Tampermonkey (`test/fakes/`). The clock is fixed and Anki's day starts at 4 AM. Each
test loads the modules afresh, like a page load; two loads at once stand in for two tabs.

These are run by hand before a release:

| Command                  | What it does                                                                                                                                                                     |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm test:anki`         | Runs the script on a throwaway collection in a real Anki, with a simulated Bunpro, and checks that Anki and AnkiConnect behave as the simulated ones do. Linux only.             |
| `pnpm test:browser`      | Runs the built script in a new headless Zen with an empty profile, on a simulated Bunpro page. `BROWSER=helium` uses Helium; `BROWSER=firefox` or `chrome` needs `BROWSER_PATH`. |
| `pnpm test:bunpro`       | Checks the replies of the real Bunpro, field by field. Read-only. Needs `BUNPRO_TOKEN` (in `.env`).                                                                              |
| `pnpm test:bunpro:write` | **Changes the real account:** adds, answers, moves and removes the vocab in `test/live/whitelist.ts`. Those must not be in your reviews. Close all Bunpro tabs first.            |

No test runs the script in Tampermonkey or on Bunpro's real pages; that is done by hand.

## Releasing

1. Bump `version` in `package.json` and update `CHANGELOG.md`.
2. Push a `vX.Y.Z` tag. The workflow checks, tests and builds the script and attaches it to a GitHub
   release.

A version with a hyphen (`v1.0.0-rc.1`) becomes a pre-release. Installed scripts aren't offered it, so
install it from its release page.
