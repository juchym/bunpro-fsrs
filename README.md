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
Notifications_, which marks them read, and go to the browser console too.

While a bunpro.jp tab is open (in the background too), the script keeps Bunpro in step with Anki, one way:

- an item due in Anki is due on Bunpro;
- an item that isn't due in Anki isn't due on Bunpro (it's moved to Anki's date);
- answers given on another device or in a browser without the script are sent to
  Anki. Tested with bunpro.jp on a phone; Bunpro's mobile apps should work the same,
  but are untested. This needs the stubs' `BridgeState` field, which the script
  manages: Bunpro's answer count, the misses worked out from its accuracy, and when
  the last browser answer was given, in versioned JSON. Note types made before 0.1.4
  need the field added in Anki (Tools → Manage Note Types → Fields); until then, syncing
  stops and says so. A stub whose state was written by a newer version of the script is
  left alone, with a warning to update.

It checks the items due in Anki every minute and every bridged item once an hour;
_Settings → Sync now_ (or the Tampermonkey menu) does a full check at once.

_In Anki ✓_ on an item page shows both schedules side by side and has _Unbridge…_,
which deletes the stub and hands the item back to Bunpro's own schedule. Deck pages can
unbridge a whole deck, and _Settings → Unlink…_ stops the bridge altogether.

### Things to know

- **Anki must be running.** Answers it can't take wait in bunpro.jp's IndexedDB
  (even after you close the tab) and wait until Anki takes them. Clearing the
  site's data drops them; syncing then finds them as answers given elsewhere.
- **Don't study the Bunpro deck in Anki:** the stubs only let FSRS schedule. Tune its
  preset as you like (steps, retention, parameters). Unbridged items keep Bunpro's own
  schedule.
- **To start a bridged item over, reset its card in Anki** (Browse → Cards → Reset). The
  script removes the item from your Bunpro reviews, and it comes back as a Bunpro lesson.
  A reset on Bunpro doesn't reset
  it in Anki: Anki keeps its schedule and Bunpro follows it at the next sync. Answers
  given on Bunpro after the reset still reach Anki, and the reset is reported once.
  (A lower answer count on Bunpro without a reset since the item was bridged is just
  recorded.)
- **To stop studying a bridged item, unbridge it:** removing it from reviews on Bunpro is
  undone. The script adds it back (at once if you removed it in this browser, else at
  the next full check), due now or at the stage Anki's interval gives, and says so, as
  long as its card isn't new in Anki.
- **Items Bunpro schedules with its own FSRS can't be bridged.** A bridged item that
  switches to it is left alone on Bunpro and reported once: unbridge it. Until then, only
  answers given in this browser still reach Anki.
- **Auto-bridged lessons ignore the deck's Default Progress Level.** The stub starts as
  a new card (Again for the write-up, Again per quiz miss, then Good) and the item moves
  to Anki's date. An item you bridge later starts from the stage Bunpro gave it.
- **Answers from elsewhere** (another device or browser) reach Anki at the first sync,
  dated then: Anki can't take a backdated answer without rescheduling the whole deck.
  The cost is small (FSRS-6 defaults, 0.85 retention):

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
  on:** "Recover answers from unfinished wrap-ups", "…from the last session", "…from the
  last 24 hours" and "Recover answers older than 24 hours". Turning one off means those answers aren't
  sent to Anki; Anki keeps its schedule. What was ignored this way can still be sent with
  Recover on its entry in Settings → Log, unless the item changed since. With the wrap-ups
  switch off, a miss given elsewhere whose wrap-up you then pass here reaches Anki as Good
  only.
- **Each miss is its own Again.** Missing a wrap-up re-ask several times in the
  browser reaches Anki as several Agains. So do misses given elsewhere that are still
  in wrap-up: when a review page opens here, the script reads the misses Bunpro counts
  for the item from the page's own list and sends the Agains Anki doesn't have, one
  each, so finishing the wrap-up here then sends its Good. Misses elsewhere reach
  Anki within a few minutes while a bunpro.jp tab is open (a sync leaves an item alone
  only while an answer given here is on its way to Bunpro), or when a review page
  opens; Anki has to be reachable then. After the wrap-up is passed they come as one Again from the history.
- **Items mid-wrap-up are left alone.** While Bunpro counts misses for an item that
  haven't been closed by a passed wrap-up (also if you left the wrap-up unfinished), syncing
  doesn't move it; it follows Anki again once the wrap-up is passed.
- **Timing.** An item due in Anki is due on Bunpro within a minute while a bunpro.jp tab
  is open (background tabs may check less often); until then, other devices show
  Bunpro's own schedule. An item Bunpro releases before Anki wants it is moved within
  a minute of coming due on Bunpro, also when it comes due just by time passing.
  Actions on Bunpro's page (reset, set stage) are followed at once: a bridged item you
  change there is checked within a second or two. Changes made elsewhere (another device
  or browser) are followed within a minute: the script watches Bunpro's review queue
  (one cheap request a minute across all tabs) and checks the bridged items it finds
  due that Anki doesn't want yet (it lists 500 at most). The hourly full check stays as
  the backstop, also for items that lie beyond those 500. When you start a review
  session on this computer, the script first makes Bunpro's due items match Anki's
  (waiting up to 5 seconds), so the session holds what Anki has due. While a sync runs,
  Bunpro's page waits (up to 3 seconds) before reading its due counts, so the review
  button shows the counts after the sync.
- **Bunpro sets stages, not dates.** The script puts an item at the stage Anki's interval
  gives, by a rule you choose in Settings. Later (the default) takes the lowest stage whose
  interval (with your interval modifier) is at least Anki's interval, and Master past
  176 days: if the script stops, Bunpro errs late, bringing items back around Anki's date
  or later. Earlier takes the highest stage whose interval is at most Anki's interval
  (Master from 730 days): if the script stops, Bunpro errs early, bringing items back
  around Anki's date or earlier; while it runs, an item whose interval is between two
  stages comes due on Bunpro before Anki wants it and is moved again, so more Bunpro
  writes. Bunpro's date may come a little before Anki's due day (with daily
  timing, 3 AM against Anki's 4 AM rollover); on Anki's due day a sync lowers the item
  one stage, which makes it due at once, and it also moves the item again if Bunpro
  brings it back before Anki wants it. If the bridge stops, Bunpro's schedule is close
  to Anki's. Items in a learning step aren't moved. Master+ brings a Master item back
  about 8 months after it gets there; if Anki doesn't want it yet, the script sets it
  to Master again, which starts the 8 months over.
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

## Development

```sh
pnpm install
pnpm dev           # serves the script; install the dev URL it prints in Tampermonkey
pnpm build         # dist/bunpro-fsrs.user.js
pnpm verify        # every check below except mutate, then the build
pnpm typecheck
pnpm lint          # ESLint: typescript-eslint + @eslint-react
pnpm test          # Vitest: syncing and forwarding against fake Bunpro and Anki
pnpm test:anki     # opt-in, Linux: AnkiConnect scenarios on a throwaway real Anki and the fake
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
