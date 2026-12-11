# Bunpro FSRS

A Tampermonkey userscript that lets Anki's FSRS schedule your Bunpro reviews.
Each bridged Bunpro item gets a stub card in Anki. Your Bunpro answers go to
the stub, and the script moves the item in Bunpro to match the date Anki gives it.

Status: early. Feedback and bug reports welcome.

## Requirements

- Desktop browser with [Tampermonkey](https://www.tampermonkey.net/)
- Anki with [AnkiConnect](https://ankiweb.net/shared/info/2055492159), running while you review

## Install

Open the latest `bunpro-fsrs.user.js` from
[Releases](https://github.com/juchym/bunpro-fsrs/releases/latest) and let Tampermonkey install it.

## Usage

1. **Set up** (Tampermonkey menu → _Settings_, with Anki running). _Create new_ makes a
   deck, a preset cloned from one of yours, and the stub note type. _Link existing_
   links a deck you set up before. Close Anki's Browser and editor windows first.
2. **Bridge items.** On a grammar or vocab page, _Bridge to Anki_ (bottom left) creates
   the item's stub from its Bunpro state. On a deck page, _Bridge deck to Anki_ does
   this for every item of the deck you've started. In Settings you can also bridge new
   lessons automatically, per item type.
3. **Review on bunpro.jp as usual.** Each answer goes to the item's stub, FSRS picks the
   next date, and the script moves the Bunpro item so it comes back on that date. A
   notice in the bottom-left corner shows what happened.

_In Anki ✓_ on an item page shows both schedules side by side and has _Unbridge…_,
which deletes the stub and hands the item back to Bunpro's own schedule. Deck pages can
unbridge a whole deck, and _Settings → Unlink…_ stops the bridge altogether.

Things to know:

- Anki has to be running while you review. Answers it can't take wait in Tampermonkey
  and go through later, for up to a day.
- Don't study the Bunpro deck in Anki: the stubs are only there for FSRS to schedule.
  Its preset is yours to tune (steps, retention, FSRS parameters).
- Review in the browser. Bunpro's mobile apps bypass the script; an item due in Anki
  shows up there only after a bunpro.jp page has made it due.
- Items you haven't bridged keep Bunpro's own schedule.
- Bunpro has no way to set a review date, so the script sets the stage whose interval
  reaches Anki's date and makes the item due when Anki wants it. It assumes Bunpro's
  default interval modifier (1.0).
- Master+ hasn't been tested with the bridge.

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
