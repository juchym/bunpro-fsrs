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

While a bunpro.jp tab is open, the script keeps Bunpro in step with Anki, one way:

- an item due in Anki is due on Bunpro;
- an item that isn't due in Anki isn't due on Bunpro (it's moved to Anki's date);
- answers given on another device or in a browser without the script are sent to
  Anki. Tested with bunpro.jp on a phone; Bunpro's mobile apps should work the same,
  but are untested. This needs the stubs' `BunproCounts` field, which the script
  manages: Bunpro's answer count, the misses worked out from its accuracy, and when
  the last browser answer was given. Set-ups from before 0.1.4 add it in Settings,
  which makes Anki ask for a one-way sync once.

It checks the items due in Anki every minute and every bridged item once an hour;
_Settings → Sync now_ (or the Tampermonkey menu) does a full check at once.

_In Anki ✓_ on an item page shows both schedules side by side and has _Unbridge…_,
which deletes the stub and hands the item back to Bunpro's own schedule. Deck pages can
unbridge a whole deck, and _Settings → Unlink…_ stops the bridge altogether.

Things to know (also in Settings):

- Anki has to be running while you review. Answers in the browser go to Anki at once;
  ones it can't take wait in Tampermonkey (even if you close the tab) and go through
  later, for up to a day.
- Don't study the Bunpro deck in Anki: the stubs are only there for FSRS to schedule.
  Its preset is yours to tune (steps, retention, FSRS parameters).
- Items you haven't bridged keep Bunpro's own schedule.
- Answers given elsewhere (another device or browser) reach Anki at the next sync on
  bunpro.jp, dated then (AnkiConnect can't backdate an answer). With FSRS-6 defaults at
  0.85 retention:

    | Card (stability) | Synced late by | Next interval | Recall when it comes due |
    | ---------------- | -------------- | ------------- | ------------------------ |
    | Young (5 days)   | 3 days         | +13%          | 83.5%                    |
    |                  | 7 days         | +27%          | 81.9%                    |
    | Middle (20 days) | 7 days         | +8%           | 84.0%                    |
    | Mature (60 days) | 14 days        | +5%           | 84.3%                    |

    A sync on the same Anki day changes nothing, misses barely matter (stability resets
    either way), and the next review corrects the error. Prefer the browser if most of
    your reviews would otherwise be late: late dates are also noise for FSRS's optimizer.

- Bunpro doesn't record which answers were misses, so the script estimates them as
  answers × (1 − accuracy), with accuracy truncated to a whole percent. That's exact
  up to 100 answers to an item; past that, an answer from another device can now and
  then be taken as the wrong grade. Answers in the browser are seen as given, and each
  reaches Anki once, even if you close the tab while it's being sent.
- A missed answer reaches Anki as Again, then Good for its wrap-up, as in the browser
  (Bunpro counts the two as one answer). Several answers to one item between syncs
  reach Anki as one: their order is unknown.
- Not supported yet: missing an item elsewhere and finishing its wrap-up in a browser
  with the script (Anki gets only the Good), and missing a wrap-up re-ask several times
  in a browser with the script (may reach Anki as several Agains, where Bunpro's count
  gives one miss).
- An item that comes due in Anki is due on Bunpro within a minute (while a bunpro.jp
  tab is open). One that Bunpro brings back early is moved back at the next full check,
  within an hour. Until a sync runs, other devices show what Bunpro has due. After a sync
  that made items due or moved them, the script has Bunpro refresh its review button
  and badge.
- Bunpro has no way to set a review date, so the script sets the stage whose interval
  reaches Anki's date and makes the item due when Anki wants it. Bunpro's stage, level
  and stats don't mean much for bridged items. It assumes Bunpro's default interval
  modifier (1.0).
- The script never moves an item to Master on Bunpro (FSRS doesn't retire cards):
  intervals past 176 days park at stage 11 and are moved again when Bunpro brings them
  back. So Master+ doesn't affect bridged items, except one bridged while already at
  Master, which stays there until Anki wants it.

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
