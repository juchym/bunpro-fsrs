# Bunpro FSRS

A Tampermonkey userscript that lets Anki's FSRS schedule your Bunpro reviews.
Each bridged Bunpro item gets a stub card in Anki. Your Bunpro answers go to
the stub, and the script moves the item in Bunpro to match the date Anki gives it.

Status: early development.

## Requirements

- Desktop browser with [Tampermonkey](https://www.tampermonkey.net/)
- Anki with [AnkiConnect](https://ankiweb.net/shared/info/2055492159), running while you review

## Install

Open the latest `bunpro-fsrs.user.js` from
[Releases](https://github.com/juchym/bunpro-fsrs/releases/latest) and let Tampermonkey install it.

## Development

```sh
pnpm install
pnpm dev        # serves the script; install the dev URL it prints in Tampermonkey
pnpm build      # dist/bunpro-fsrs.user.js
pnpm typecheck
pnpm lint       # ESLint: eslint-config-preact + typescript-eslint
pnpm format
```

ESLint lives in `tools/eslint`, a workspace package with its own TypeScript 6.0:
typescript-eslint needs TypeScript's JS API (< 6.1), which the project's native
TypeScript 7 doesn't have. `tsc` and `pnpm typecheck` stay on TypeScript 7.

After a change to the userscript header (`@connect`, `@grant`, …), restart `pnpm dev`,
reinstall the dev script from the install URL and reload the page: the dev loader passes
the GM functions under a key hashed from the header. In Firefox/Zen, allow bunpro.jp to access local apps when asked: the dev
loader loads the code from `127.0.0.1:5173`.

To release, bump `version` in `package.json`, update `CHANGELOG.md`, and push a
`vX.Y.Z` tag. The workflow builds the script and attaches it to a GitHub release.
