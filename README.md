# Bunpro FSRS

A Tampermonkey userscript that lets Anki's FSRS schedule your Bunpro reviews.
Each bridged Bunpro item gets a stub card in Anki. Your Bunpro answers go to
the stub, and the script moves the item in Bunpro to match the date Anki gives it.

Feedback and bug reports are welcome.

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
2. **Bridge items.** On a grammar or vocab page, click the status icon, then _Bridge to
   Anki_: it creates the item's stub from its Bunpro state. On a deck page, _Bridge deck
   to Anki_ (behind the icon too) does this for every item of the deck you've started. In
   Settings you can also bridge new lessons automatically, per item type.
3. **Review on bunpro.jp as usual.** Each answer goes to the item's stub, FSRS picks the
   next date, and the script moves the Bunpro item so it comes back on that date.

**Where the script's messages appear.** A small status icon sits in the bottom-left corner
of every Bunpro page: syncing (spinning), synced (with the time of the last sync when you
hover it), disconnected (Anki can't be reached, or no deck is linked), or unread warnings
or errors. Drag it anywhere (its place is kept). Click it for _Settings_ and, on item and
deck pages, the bridge button (both are icons, named on hover): a link to bridge an item
or a deck, a crossed-out link for a bridged item, a broken link for one not in your
reviews or after an error. A click on it opens or closes its panel. A green dot on the
status icon marks a bridged item, a red one a bridge button that failed. All messages
(what was moved, each answer's new date, warnings and errors) are listed in _Settings →
Log_, which marks them read, and go to the browser console too. The Log can be searched, and
_Export_ saves all of it, with Bunpro's and Anki's numbers, as a JSON file.

_In Anki ✓_ on an item page shows both schedules side by side and has _Unbridge…_,
which deletes the stub and hands the item back to Bunpro's own schedule. Deck pages can
unbridge a whole deck, and _Settings → Unlink…_ stops the bridge altogether
(the stubs stay in Anki).

### The rules

Anki decides the schedule and Bunpro follows. While a bunpro.jp tab is open (in the
background too), the script keeps these true for every bridged item:

| #   | Rule                                                                        | If it isn't so, the script                                                                        | Within   |
| --- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | -------- |
| 1   | An item that isn't new in Anki is in your Bunpro reviews.                   | adds it back                                                                                      | an hour  |
| 2   | An item that is new in Anki isn't in your Bunpro reviews.                   | removes it; it comes back as a lesson                                                             | a minute |
| 3   | Every answer Bunpro has counted has reached Anki.                           | sends Anki the missing answers                                                                    | an hour  |
| 4   | An item due in Anki is due on Bunpro.                                       | lowers it to the stage of rule 6 (raising it first if need be; in a (re)learning step, one stage) | a minute |
| 5   | An item not due in Anki isn't due on Bunpro.                                | sets the stage of rule 6 (if it's there already, lowers it first)                                 | a minute |
| 6   | An item not in a (re)learning step is at the stage its Anki interval gives. | sets that stage (a due item stays due)                                                            | an hour  |

What it changes is listed in _Settings → Log_.

**When.** The check every minute covers the items that are due or new in Anki, and those
due on Bunpro but not in Anki (among the first 500 in Bunpro's review queue). Every
bridged item is checked once an hour, on loading a page if the last such check is over an
hour old, and by _Settings → Sync now_ (or the Tampermonkey menu). So most answers given
elsewhere reach Anki within a minute, as their items are still due in Anki. Browsers
may slow the checks down in background tabs. Two things don't wait:

- A bridged item you change on its Bunpro page in this browser (reset, remove, set stage)
  is checked by all the rules within a second or two.
- When you start a review session here, the script first makes Bunpro's due items match
  Anki's (waiting up to 5 seconds by default; change that with _Pre-session sync timeout_ in
  _Settings → General_), so the session holds what Anki has due. While a check runs, Bunpro's
  page waits up to 3 seconds before reading its due counts, so the review button shows the
  counts after it.

**The stage (rule 6).** Bunpro sets stages, not dates, so you choose in Settings which way
the stage errs. Both count your interval modifier.

- _Later_ (the default): the lowest stage at least as long as Anki's interval, and Master
  past 176 days. If the script stops, Bunpro brings items back around Anki's date or later.
- _Earlier_: the highest stage no longer than Anki's interval, and Master from 730 days.
  If the script stops, Bunpro brings items back around Anki's date or earlier.
  While it runs, it sets the stage again on the day that gives Anki's date, so there are
  more writes to Bunpro.

An item due in Anki is at stage 11 at most: making it due takes lowering it, and there's
nothing above Master to lower from.

**What the rules leave out**

- An item in a learning or relearning step in Anki isn't moved by rules 5 and 6.
- An item with misses in an unfinished wrap-up on Bunpro isn't moved by rules 5 and 6 until
  the wrap-up is passed. Its misses still reach Anki.
- An item with an answer still on its way to Bunpro or Anki waits for the next check.
- An item Bunpro schedules with its own FSRS is left alone (see below).
- A stub that was never scheduled in Anki (the tab closed while it was being made) is only
  reported: rule 2 doesn't remove its item. Unbridge the item and bridge it again.
- Several answers from elsewhere that are no longer in Bunpro's history (the last 24 hours
  and the last session) reach Anki as one: a miss if any of them was missed.
- Answers from elsewhere aren't sent if you turned off their switch under _Experiments_ in
  Settings (see below).
- A suspended or buried stub counts as not due in Anki. An answer to its item isn't sent
  to Anki; the Log says so.

**Good to know**

- Bunpro's day may start before Anki's: with daily timing Bunpro releases items at 3 AM,
  and Anki's day starts at 4 AM by default. An item released in between is moved away
  (rule 5) and made due again when Anki's day starts (rule 4).
- To tell whether setting a stage again reaches Anki's date, the script assumes Bunpro
  rounds down, with daily timing to 3 AM in the time zone set on Bunpro and with hourly
  timing to the full hour. It can't read the timing setting, so it waits until daily timing
  would give Anki's date and hourly timing a time after Anki's day has started.
- For the same reason, a newly bridged item's first review may come up to a day before
  Bunpro's date: 3 AM still belongs to Anki's previous day. So right after bridging a deck,
  the items Bunpro would release at the next 3 AM become due at once. After its first
  review an item follows Anki's schedule. To avoid both, set _Next day starts at_ in Anki's
  preferences to 3.
- Until the script has run, other devices show Bunpro's own schedule.
- Master+ brings a Master item back about 8 months after it gets there. If Anki doesn't
  want it yet, the script sets it to Master again, which starts the 8 months over.

### Things to know

- **The stubs keep Bunpro's counts.** Each stub's `BridgeState` field holds Bunpro's
  answer count and the misses worked out from its accuracy, in versioned JSON; the script
  manages it and finds answers given elsewhere by it. Note types made before 0.1.4 need the
  field added in Anki (Tools → Manage Note Types → Fields); until then, syncing stops and
  says so. A stub whose state was written by a newer version of the script is left alone,
  with a warning to update.
- **Anki must be running.** Answers it can't take wait in bunpro.jp's IndexedDB
  (even after you close the tab) and wait until Anki takes them, except those to a
  suspended or buried stub (see above). Clearing the site's data drops them; syncing
  then finds them as answers given elsewhere.
- **Don't study the Bunpro deck in Anki:** the stubs only let FSRS schedule. Tune its
  preset as you like (steps, retention, parameters). Unbridged items keep Bunpro's own
  schedule.
- **To start a bridged item over, reset its card in Anki** (_Reset…_ in the Browser,
  _Forget_ in older versions): by rule 2 it leaves your Bunpro reviews and comes back as a
  lesson, whose answers go to the same stub. A reset on Bunpro doesn't reset it in Anki: by
  rules 4 to 6 Bunpro goes back to Anki's schedule. The reset is reported once, and answers
  given on Bunpro after it still reach Anki.
- **To stop studying a bridged item, unbridge it.** If you only remove it from reviews on
  Bunpro, rule 1 adds it back.
- **Items Bunpro schedules with its own FSRS can't be bridged.** A bridged item that
  switches to it is left alone on Bunpro and reported once: unbridge it. Until then, only
  answers given in this browser still reach Anki.
- **Auto-bridged lessons ignore the deck's Default Progress Level.** The stub starts as
  a new card (Again for the write-up, Again per quiz miss, then Good) and the item moves
  to Anki's date. An item you bridge later starts from the stage Bunpro gave it.
- **Answers from elsewhere** (another device, or a browser without the script) reach Anki
  at the first check that finds them (rule 3). Tested with bunpro.jp on a phone; Bunpro's
  mobile apps should work the same, but are untested. They are dated at that
  moment: Anki can't take a backdated answer without rescheduling the whole deck. The cost is small (FSRS-6 defaults, 0.85 retention):

    | Card (stability) | Synced late by | Next interval | Recall when it comes due |
    | ---------------- | -------------- | ------------- | ------------------------ |
    | Young (5 days)   | 3 days         | +13%          | 83.5%                    |
    |                  | 7 days         | +27%          | 81.9%                    |
    | Middle (20 days) | 7 days         | +8%           | 84.0%                    |
    | Mature (60 days) | 14 days        | +5%           | 84.3%                    |

    A sync the same Anki day changes nothing, misses barely matter, and the next review
    corrects the rest. Late dates are noise for FSRS's optimizer, though, so prefer the
    browser if most of your answers would be late.

- **Answers from elsewhere are sent as given** if they're in Bunpro's history, which
  covers the last 24 hours and the last session. Notices call what is recovered from
  Bunpro _reviews_, Correct or Missed (one step of an item's review count, a miss and
  its wrap-up pass included), and what is sent to Anki _answers_ (one grade each: Again,
  Good). Each review in the
  history reaches Anki as its own answers: a miss as Again, then Good for its wrap-up,
  as in the browser. Within one hour the history lists misses before correct answers,
  so a miss and a correct answer from the same hour may reach Anki in the wrong order.
  Older reviews aren't in the history: they are recovered from Bunpro's review
  statistics (the item's totals), and reach Anki as one review (Again, then Good if any
  was a miss; Good otherwise). Their misses are worked out as reviews × (1 − accuracy),
  exact up to 100 reviews of an item; past that the notice says the Missed count may
  not be accurate. Reviews older than 24 hours from a session that isn't your last one are
  recovered this way too, even if that session ended within the 24 hours.
- **One notice per source.** What is recovered from elsewhere is told by where it came
  from (the last session, the last 24 hours, older than 24 hours): the reviews found
  (Correct or Missed; counts when there are more than three), what that source loses
  (exact times and repeated misses; for older reviews also their order), and, as its
  own sentence, the answers sent to Anki with their grades, "not yet in Anki". A review
  both history lists have is told under the last session, unless only the last 24 hours
  sent it. Past 100 reviews of an item the older notice adds that its Missed count may
  not be accurate. A source whose switch is off is told as "Detected" with "Ignored".
  Misses still in a wrap-up say their exact times are unknown. After these comes one
  notice for each answer sent ("Again → relearning, next step 2:48 PM"), the last with
  the Bunpro item's new stage; a new lesson is told as "new lesson bridged." first.
- **Each way of recovering answers has a switch under Experiments in Settings, all
  on**, under "Recover answers given elsewhere": "From unfinished wrap-ups", "From the last
  session", "From the last 24 hours" and "Older than 24 hours". Turning one off means those
  answers aren't sent to Anki; Anki keeps its schedule. What was ignored this way can still be
  sent with Recover on its entry in Settings → Log, unless the item changed since. With the
  wrap-ups switch off, a miss given elsewhere whose wrap-up you then pass here reaches Anki as
  Good only.
- **Each miss is its own Again.** Missing a wrap-up re-ask several times in the
  browser reaches Anki as several Agains. So do misses given elsewhere that are still
  in wrap-up: when a review page opens here, the script reads the misses Bunpro counts
  for the item from the page's own list and sends the Agains Anki doesn't have, one
  each, so finishing the wrap-up here then sends its Good. Misses elsewhere reach
  Anki within a minute while a bunpro.jp tab is open, or when a review page opens; Anki
  has to be reachable then. After the wrap-up is passed they come as one Again from the
  history.
- **Rare case that can go wrong:** answers still waiting when Bunpro gives the item a
  new review id (not seen in practice) are dropped.

## Upgrading from before 1.0

Before 1.0 the stub note type's state field was called `BunproCounts`; it is now `BridgeState`.

1. Open Bunpro in a browser with the script and let it sync (after any reviews on other
   devices), and check no answer is waiting (no "will retry" notices). The old field's
   contents are replaced on the next sync, so answers given elsewhere and not yet synced
   would not reach Anki.
2. Close your Bunpro tabs, and Anki's Browser and editor.
3. In Anki, Tools → Manage Note Types → the stub type → Fields: rename `BunproCounts` to
   `BridgeState`. A rename alone doesn't need a one-way full sync: AnkiWeb syncs it as usual.
4. Update the script in every browser you use it in.

## How it's tested

The script changes data on Bunpro and in Anki, so here is what is checked, and what isn't.

- **Automatically, on every push:** the tests run the script against a simulated Bunpro
  and a simulated Anki. They cover the six rules, answers from other devices, lost
  connections, two tabs at once, setting up and unlinking. Every line and branch of the
  code has to run.
- **Against a real Anki, by hand before a release:** on a throwaway collection, with a
  simulated Bunpro, the script sets up a deck, bridges items, sends answers, syncs both
  ways, relinks and unbridges. Other checks confirm that Anki and AnkiConnect behave as
  the simulated ones do.
- **Against the real Bunpro, by hand before a release:** the script's own read requests are
  sent to Bunpro and the replies checked, field by field. It only reads.
- **Writing to the real Bunpro, by hand:** a second run sets stages, adds and removes, and
  opens review sessions, on a short list of vocab only (`test/live/whitelist.ts`), none of it
  in reviews, then removes it again. On the first two words it also answers, correct and
  wrong, each answer sent twice, to check how Bunpro counts a repeat, and it changes their
  stage while a session is open, to see how Bunpro takes the answers after that.
- **In a real browser, by hand** (`pnpm test:browser`, not on GitHub): the built userscript in a
  new headless Zen or Helium with an empty profile, on a simulated Bunpro page, with the same
  simulated Bunpro and Anki. It checks that the script starts before the page's own scripts,
  sends answers, holds a session's start, shows Settings and the Log, takes over the Log of
  1.0.1, sends each answer once with two tabs open, and shows the bridge button. Stand-ins
  replace Tampermonkey, so it tests neither Tampermonkey nor Bunpro's real pages.
- **On a real Bunpro account, by hand:** setting up, bridging and unbridging, reviews on
  the computer and on a phone, and changes made on Bunpro's page. A separate read-only
  script (not in this repository) compares every bridged item in Bunpro and Anki with the
  six rules.

**What isn't covered:** no automated test changes anything on the real Bunpro (only that
run by hand does), or runs the script on Bunpro's real pages or in Tampermonkey. The script
uses Bunpro's internal API, which can change without notice. It checks the format of the main
data it reads and stops the sync if that doesn't fit, but it can't recognise every change.
It's developed and used in Zen (Firefox-based) on Linux, with Tampermonkey; other setups
are less tested.

**To be safe,** back up your Anki collection first (File → Create Backup), and bridge a
few items before a whole deck. The script can't undo its stage changes on Bunpro.

## Development

```sh
pnpm install
pnpm dev           # serves the script; install the dev URL it prints in Tampermonkey
pnpm build         # dist/bunpro-fsrs.user.js
pnpm verify        # every check below except mutate, then the build
pnpm typecheck
pnpm lint          # ESLint: typescript-eslint + @eslint-react
pnpm test          # Vitest: syncing and forwarding against fake Bunpro and Anki
pnpm test:anki     # opt-in, Linux: the script and AnkiConnect scenarios on a throwaway real Anki
pnpm test:browser  # opt-in: the built script in headless Zen (BROWSER=helium; BROWSER=firefox|chrome with BROWSER_PATH)
pnpm test:bunpro   # opt-in: read-only check of the real Bunpro; needs BUNPRO_TOKEN (in .env)
pnpm test:bunpro:write  # CHANGES the whitelisted vocab on the real account; close all Bunpro tabs
pnpm knip          # unused files, exports and dependencies
pnpm depcruise     # the layers: bunpro/ < anki/ < bridge/ < ui/, no cycles
pnpm coverage      # fails unless every line and branch runs (coverage/index.html)
pnpm mutate        # Stryker: which code changes no test notices (reports/mutation/)
pnpm format:check  # Prettier, without changing files
pnpm format:write  # Prettier, fixing files
```

ESLint (typescript-eslint, @eslint-react) and dependency-cruiser need TypeScript's JS API (< 6.1),
which the project's native TypeScript 7 doesn't have. `pnpm-workspace.yaml` gives them
TypeScript 6.0 of their own; `tsc` and `pnpm typecheck` stay on TypeScript 7.

After a change to the userscript header (`@connect`, `@grant`, …), restart `pnpm dev`,
reinstall the dev script from the install URL and reload the page: the dev loader passes
the GM functions under a key hashed from the header. In Firefox/Zen, allow bunpro.jp to access local apps when asked: the dev
loader loads the code from `127.0.0.1:5173`.

The tests (`test/`) run the script's own code, request layer included, against an
in-memory Bunpro, AnkiConnect and Tampermonkey (`test/fakes/`), with the clock fixed and
Anki's day starting at 4 AM. Each test loads the modules afresh, like a page load; two
loads at once stand in for two tabs, sharing storage and the Web Lock.

To release, bump `version` in `package.json`, update `CHANGELOG.md`, and push a
`vX.Y.Z` tag. The workflow checks, tests and builds the script and attaches it to a GitHub release.
A version with a hyphen (`v1.0.0-rc.1`) becomes a pre-release: installed scripts aren't offered it,
so install it from its release page.
