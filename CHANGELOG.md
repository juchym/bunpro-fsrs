# Changelog

## Unreleased

- A miss you make on another device after resetting an item on Bunpro now reaches Anki. Before,
  an unfinished miss from before the reset could be taken for it, so Anki never got the Again.

## 1.2.0

Nothing to do when upgrading from 1.1.

- In the Log, an item's title links to its Bunpro page (opens in a new tab), for entries from
  1.1.0 on.
- An item Bunpro would bring back before Anki's due date now has its stage set again once that
  reaches Anki's date (checked once an hour, below Master), so it doesn't come due too early.
  This mostly concerns the _Earlier_ stage setting, and items just out of a wrap-up.
- _Settings_ has a new look. _General_ and _Experiments_ are in groups under headings, with
  shorter texts; _Sync now_ is a button with an icon; _Set up again_ and _Unlink…_ are under
  _Anki deck_; _Reset position_ is always shown, and greyed out while the status icon is in its
  default place.
- _Settings → General_ has a new setting, _Pre-session sync timeout_: how long a review
  session you start waits, at most, while Bunpro's due items are made to match Anki's (in
  seconds, 5 by default, as before). A change applies when you next load a Bunpro page.
- An item due in Anki is now at the stage that matches its Anki interval (at most the one
  below Master), not one below its present stage: the script raises it before lowering it where
  needed. Items due on both sides at another stage are corrected once an hour, and an item added
  back to your reviews while due in Anki gets that stage too. Items in a learning step are lowered
  as before.
- With AnkiConnect 26.12.25.0 or later, when a card is due in Anki shows in the Log and the item
  panel even if no review card is due within 60 days (before, the Log could say "due ? in Anki").
  Older versions work as before.
- An item due in Anki is now made due on Bunpro even with misses in an unfinished wrap-up there.
  Before, one whose stage was raised during the wrap-up stayed hidden until its new date.

## 1.1.0

Nothing to do when upgrading from 1.0: the existing Log entries are kept.

### The Log

- There is one entry for each item and event, saying what happened and why, instead of one line
  for a whole batch. A move on Bunpro gives the stage and the next review before and after it.
  Each answer sent to Anki gets an entry, and so does the move on Bunpro that follows it. The
  bridged and unbridged entries say the stage, when the card is due in Anki and its interval.
- It keeps the newest 10,000 entries instead of 200. The tab shows the newest 100, and _Show
  more_ adds 100 more.
- It can be searched, across all entries, and exported to a JSON file. The file also has
  Bunpro's numbers for the review and Anki's for the card, stored with each new entry about an
  item.
- Clearing it (now an icon button at the top of the tab) asks first.
- It is also there while no deck is linked, as a tab beside the two ways of setting up.
- _Settings → Sync now_ only counts the changed items and points to the Log.
- The hint to reload a review session is gone.

### Unlinking

- Unlinking no longer offers to delete the stubs, whose review history would go with them: they
  stay in Anki, so the deck can be linked again. To remove them, delete their notes in Anki.
- Linking and unlinking are listed in the Log, with how many waiting answers unlinking dropped.

### Fixed

- An answer given on Bunpro's page to a suspended or buried item is warned about once. The next
  check no longer takes it for an answer from another device, which gave a second warning, or
  sent it to Anki if you had unsuspended the item by then.

## 1.0.1

- Automatic syncs that keep failing are now told in the Log, not only in the browser console:
  at once if Bunpro seems to have changed (the script may need an update), otherwise after an
  hour without a full check getting through. Being signed out of Bunpro or not reaching Anki
  isn't logged.

## 1.0.0

All changes are since 0.2.4. The script is the same as 1.0.0-rc.1.

**Upgrading needs a manual step in Anki.** The stub's state field is renamed from
`BunproCounts` to `BridgeState` and holds versioned JSON; until you rename it, nothing syncs.
The steps are under "Upgrading from before 1.0" below. After it, the first full check moves your
bridged items to the stages described below.

### Upgrading from before 1.0

1. Open Bunpro in a browser with the script and let it sync (after any reviews on other
   devices), and check no answer is waiting (no "will retry" notices). The old field's
   contents are replaced on the next sync, so answers given elsewhere and not yet synced
   would not reach Anki.
2. Close your Bunpro tabs, and Anki's Browser and editor.
3. In Anki, Tools → Manage Note Types → the stub type → Fields: rename `BunproCounts` to
   `BridgeState`. A rename alone doesn't need a one-way full sync: AnkiWeb syncs it as usual.
4. Update the script in every browser you use it in.

### Following Anki

- The script now keeps six rules for every bridged item, listed under "The rules" in the
  README. Items that are due or new in Anki are checked every minute, all of them every hour.
- The Bunpro stage follows Anki's interval, so Bunpro's own schedule stays close to Anki's
  if the script stops. A new setting chooses the side it errs on: _Later_ (the default), the
  lowest stage at least as long as the interval, or _Earlier_, the highest stage no longer.
- Changes made on Bunpro's page (reset, remove, set stage) are followed at once, and those
  made on another device within a minute if they make an item due that Anki doesn't want
  yet. So is an item that Bunpro releases before Anki's day starts.
- Starting a review session first makes Bunpro's due items match Anki's (waiting up to 5
  seconds). While a check runs, Bunpro's page waits up to 3 seconds before reading its due
  counts, so the review button is right.
- To start an item over, reset its card in Anki: it leaves your Bunpro reviews and comes
  back as a lesson, whose answers go to the same stub.
- An item removed from your Bunpro reviews while Anki still schedules it is added back. To
  stop studying an item, unbridge it.
- A Master+ item that Bunpro brings back before Anki wants it is set to Master again, which
  restarts its Master+ date.
- An item at stage 0 that is due in Anki but not on Bunpro is made due.
- Suspended and buried stubs count as not due in Anki. An item in a (re)learning step, or in
  the middle of its wrap-up on Bunpro, isn't moved.
- Items Bunpro schedules with its own FSRS are left alone: they can't be bridged, and a
  bridged one that switches to it is reported once.
- Bridging an item reads it from Bunpro again first; if it changed since the panel opened,
  you're asked to confirm the new plan.
- Bridging a deck leaves out items bridged since the deck was read, instead of giving them a
  second stub.
- The first due dates of newly bridged mastered items are spread around their starting
  interval, as Anki's fuzz does (692 to 768 days for 730), instead of all falling on one day.
- A new stub no longer starts with a miss too many on an item with about 50 answers or more.

### Answers

- Answers given on another device or browser reach Anki as they were given (a miss as Again,
  then Good), using Bunpro's history of the last 24 hours and the last session. Older ones
  are worked out from the totals, as before.
- Misses given elsewhere reach Anki before their wrap-up is passed, one Again each.
- Experiments, a new tab in Settings, has a switch for each of the four ways of recovering
  such answers, all on. Answers ignored because a switch was off can be sent later with
  Recover, on their entry in the Log.
- Waiting answers are kept until Anki takes them, not dropped after a day (those to a
  suspended or buried stub aren't sent, and the Log says so), and one that can't be sent no
  longer holds up those of other items. They're now stored in bunpro.jp's IndexedDB;
  clearing the site's data drops them, and syncing then finds them as answers given
  elsewhere.
- An answer isn't sent twice when Anki's reply is lost, the tab closes while sending, or
  Bunpro's page reports it twice.
- Answering in two tabs at once no longer loses an answer.
- An answer is sent even while Anki has a deck's study screen open.
- Answers given after resetting an item on Bunpro reach Anki. The reset is reported once;
  Anki keeps its schedule.

### On the page

- A status icon, in the bottom-left corner until you drag it elsewhere, shows whether the
  script is syncing, synced, can't reach Anki, or has unread warnings or errors. Click it
  for Settings and, on item and deck pages, the bridge button.
- Messages are listed in Settings → Log (the last 200, each with its date and time) and in the
  browser console, instead of appearing on the page. Each answer sent to Anki has its own
  entry with its result ("Again → relearning, next step 2:48 PM"). So have the result of
  bridging a deck and any failure to bridge or unbridge, even if you left the page.
- Settings has the tabs General, Experiments and Log. Escape, the × and a click outside
  close it, and keys typed there don't trigger Bunpro's shortcuts.
- The script's panels follow the dark theme on Bunpro's older pages too.
- Each check writes one debug line to the browser console, to trace late moves.

### Setup

- Linking a deck starts a full check at once, instead of waiting for the next one.
- _Create new_ no longer fails with "Couldn't save the preset's settings" when the preset
  you clone already has the settings for stubs, like one of an earlier stub deck.

### Development

- `pnpm test:anki` (opt-in) runs AnkiConnect scenarios against a throwaway Anki.
- Releases run the same check as every push, `pnpm verify`, which now includes Prettier and
  100% coverage. `pnpm format` is split into `format:check` and `format:write`.
- A version with a hyphen is published as a pre-release, which installed scripts aren't
  offered.

## 0.2.4

- A new stub is due on the Anki day its Bunpro review falls in, as Anki schedules.
  With daily Review Queueing Timing, Bunpro's 3 AM comes before a 4 AM rollover, so
  the stub is due the day before Bunpro's date (it used to take the calendar date).
- Bunpro's SRS interval modifiers (grammar and vocab) are read from the account:
  a new stub's starting interval is the stage's interval times the modifier, and
  re-parking picks the right stage at once instead of correcting a guess.
- Linting moves to ESLint 10 with @eslint-react, replacing eslint-config-preact
  (stuck on ESLint 9). Its rules found a panel title or buttons value of 0 could show
  as a stray "0"; titles are now text only. No other change in behaviour.

## 0.2.3

- Setup's "Create new" with the name of an empty deck typed in another case
  ("bunpro" for "Bunpro") uses that deck under Anki's spelling. Before, it created the
  preset and note type, then failed its own check with "deck ID doesn't match".
- A stored sync time Tampermonkey can't read counts as never, so the hourly full check
  runs again instead of stopping for good.
- Tests cover every line and branch of the bridge (src/bridge), including bridging new
  lessons. Removes a check that could never apply and moves the "already sent" check
  to where answers are forwarded. No change in behaviour.
- Tests cover every line and branch of what the script reads from Bunpro (src/bunpro):
  its API, decks, items, settings, and the answers and lesson-quiz misses it picks up
  on Bunpro's pages. No change in behaviour.
- Tests cover every line and branch of the Anki side (src/anki): AnkiConnect's
  replies and failures, setup's checks, creation and undo, linking a deck, the FSRS
  port, and planning, creating, reading and deleting stubs. Presets are sorted by
  their UTF-8 bytes, the same code point order without a fallback that never applied.
- Tests cover every line and branch of `src/`, now including the item and deck
  panels, Settings (Create new, Link existing, unlinking, syncing), notices and
  start-up, rendered in happy-dom with Testing Library. Two branches that could never
  run are gone from the panels. No change in behaviour.

## 0.2.2

- Shorter texts in Settings and the item and deck panels. Settings links to the
  README's _Things to know_ instead of repeating it, and shows the linked deck and note
  type by ID (`did:…`, `mid:…`, searchable in Anki's Browser).
- Stricter checks in development: TypeScript's unchecked-index, exact-optional and
  index-signature rules, typescript-eslint's strict preset, knip for unused code,
  dependency-cruiser for the layers, all run on every push; `pnpm coverage` and
  `pnpm mutate` (Stryker) to find what the tests miss, and tests for the gaps it
  found. No change in behaviour.

## 0.2.1

- _Link existing_ only checks the deck: stubs whose item got a new Bunpro review are
  counted, and the next sync updates them (it has done so since 0.1.3), instead of
  linking rewriting them.
- Simpler internals: one lookup of Anki's day, one stub shape, shared helpers. No
  change in behaviour otherwise.
- The panels, notices and Settings look like Bunpro: its font, and the colours of
  your Bunpro theme (light or dark, and a shop theme's accent) instead of the
  system's light or dark. Buttons that delete stubs are marked as such.
- About a quarter smaller (162 → 124 KB): a small built-in validator replaces zod,
  checking Bunpro's and Anki's data the same way.

## 0.2.0

- **Breaking:** the stub note type must have the `BunproCounts` field. Settings no
  longer offers to add it to note types made before 0.1.4, and Link existing requires
  it. Without it, syncing stops with a warning: add the field in Anki (Tools → Manage
  Note Types → Fields; Anki then asks for a one-way sync), then sync again. Note types
  created by 0.1.4 or later already have it.
- Quick checks no longer ask Anki for its date every minute.
- Tests: `pnpm test` (Vitest) runs syncing and forwarding against fake Bunpro, AnkiConnect
  and Tampermonkey; the release workflow runs them too.
- A stub that points to an old review now says the next sync updates it (it has since
  0.1.3).
- Clearer wording on why answers from elsewhere are dated when they reach Anki, on
  exactly-once delivery, and on what unlinking stops.

## 0.1.6

- Fix: between midnight and Anki's rollover, syncing made the next Anki day's items due
  on Bunpro at once (reviewed a day early for FSRS). Only Anki's own due cards are made
  due now.
- Bunpro no longer shows an item before Anki's day starts. Bunpro releases at 3 AM, so
  with a 4 AM rollover, re-parking takes the next stage, and syncing makes the item due
  when Anki's day begins. Until a sync runs, other devices show it later than Anki's
  date. The rollover time is read from Anki.
- Items Bunpro would bring back within the next 70 minutes, before Anki wants them, are
  moved at the hourly full check, before they show (new stubs, items parked by older
  versions, items at the stage-11 cap).
- Answers from another device are taken only once the item has been unchanged on
  Bunpro for two minutes: an answer this browser was still sending could be counted
  twice.
- A lesson answer carries its item, so the new lesson is bridged even when another tab
  sends the answer.
- Background bunpro.jp tabs keep checking every minute, not only the visible one.
- Documented the rare cases that can still go wrong (Things to know).

## 0.1.5

- **Breaking:** `BunproCounts` is now JSON in Bunpro's naming, with a readable time:
  `{"times_studied":14,"misses":1,"forwarded_at":"2026-12-12T17:31:33.993Z"}`.
  `misses` is worked out from Bunpro's accuracy (Bunpro's own `review_misses` is a
  different counter). 0.1.4's `14/1` values aren't read: the first full sync after
  updating records Bunpro's counts again, without answering anything. So update before
  reviewing on another device: an answer given elsewhere that no sync has seen yet
  would be taken as already counted.
- The review button and badge are refreshed only after a sync that made items due or
  moved them (an item answered elsewhere wasn't due, so its count doesn't change).

## 0.1.4

- "Check due items now" becomes syncing: Bunpro follows Anki one way, by three rules.
    - Due in Anki → due on Bunpro. On Bunpro's side that now means due now, not later
      today.
    - Not due in Anki → not due on Bunpro: the item is moved to Anki's date.
    - Answers given elsewhere (another device or browser) reach Anki: stubs record Bunpro's
      answer and miss counts (new `BunproCounts` field; Settings adds it to older note
      types), and new answers are given to the stub, late: a missed one as Again, then
      Good for its wrap-up (Bunpro counts the two as one). Refused ones are retried
      unless the stub is suspended or buried.
- Items due in Anki are checked every minute, every item once an hour (shared by all
  tabs); syncing runs after waiting answers are sent, under the same lock.
- Every answer is stored as waiting as soon as it's captured, so syncing (in any tab)
  never takes an answer on its way to Anki for one given elsewhere and sends it twice,
  and answers survive closing the tab before they reach Anki.
- Re-parking stops at stage 11: bridged items never reach Master, so Master+ doesn't
  apply to them (the Master+ warnings now say so).
- "Sync with Anki now" (menu) and "Sync now" (Settings) replace "Check due items now";
  the Settings button is off while a sync runs, and the menu waits for it.
- Settings lists the bridge's caveats under "Things to know".
- After a sync that changed something, Bunpro's review button and badge refresh at
  once (Bunpro re-fetches its due counts on window focus; the script triggers that).
- Each answer reaches Anki exactly once: it's stored as waiting until Anki takes it,
  and the stub's `BunproCounts` field records when the last one was given, so a tab
  closed mid-send or a second tab doesn't send it again.
- One item failing (a Bunpro or Anki request) no longer stops a sync: it's listed
  under "Not synced" and the rest go on.

## 0.1.3

- The link remembers which Bunpro account its stubs belong to (an existing
  link adopts the signed-in account; Settings shows it). Signed in as another
  account, the bridge pauses with one notice instead of dropping answers and
  auto-bridging that account's lessons into the deck.
- Making due no longer repeats the same warning every minute: each problem is
  reported once (a manual check still lists them all).
- If an item has a new Bunpro review (reset, or removed and added again), its
  stub follows it automatically instead of being reported.

## 0.1.2

- An answer Anki accepted is never sent again: before, if reading the stub's
  new schedule afterwards failed (e.g. a timeout while Anki synced), the answer
  was queued and later applied a second time.
- A suspended or buried stub no longer holds up every later answer (and gets
  them all dropped after a day): its answer is skipped with a warning.
- Answers waiting for Anki are sent by one Bunpro tab at a time (Web Lock), so
  two open tabs can't send the same one twice.
- Looking up Anki's day number skips relearning cards, which made it fail and
  quietly skip moving the item on Bunpro.
- Bridging a deck deletes a batch's new notes if a request fails midway,
  instead of leaving half-made stubs behind.
- Internal cleanup: shared helpers for stub lookup, note creation and page
  mounting; one stub-creation path; dead code removed.

## 0.1.1

- Making due compares calendar dates: an item due in Anki today is made due on Bunpro
  unless Bunpro shows it today. Before, anything Bunpro showed before Anki's day ended
  counted as on time, and with daily Review Queueing Timing that included Bunpro's 3 AM
  release the next morning, so an item parked one day past Anki's date (e.g. an 11-day
  interval on the 12-day stage) came a day late.

## 0.1.0

First release.

- **Setup** (Tampermonkey menu → Settings): _Create new_ makes a deck, a preset
  (cloned from one of yours; 3 min learning step, 10 min relearning step, daily limits 0) and the stub note type. _Link existing_ links a deck you already have, checks its
  stubs against the signed-in Bunpro account and re-points stubs whose item got a new
  review.
- **Bridging**: a button on grammar and vocab pages creates the item's stub, copying
  Bunpro's state (due on the day of Bunpro's next review, interval of its stage,
  difficulty replayed from its pass/fail counts). Deck pages bridge every started item
  of the deck at once. New lessons can be bridged automatically (Settings, per item
  type): the stub starts as a new card answered Again for the write-up, Again for each
  lesson-quiz miss, then Good.
- **Answer forwarding**: each Bunpro answer for a bridged item goes to its stub (miss →
  Again, correct → Good). Answers Anki can't take yet (not running, card open in its
  reviewer) wait and are retried, for up to a day.
- **Re-parking**: after a correct answer, the Bunpro item moves to the lowest stage
  whose interval reaches Anki's due date (or the time of a learning step), so Bunpro
  doesn't show it before Anki wants it. After a miss, Bunpro's own wrap-up asks again.
- **Making due**: when a stub comes due in Anki, the item is made due on Bunpro. Checks
  run on page loads, on navigation and every minute while a Bunpro tab is visible;
  "Check due items now" (menu and Settings) checks at once.
- **Stats**: "In Anki ✓" on an item page shows Bunpro's stage and next review next to
  the stub's interval, stability, difficulty and recall.
- **Unbridging**: delete an item's stub from its stats panel, or a deck's stubs from the
  deck panel; Bunpro keeps the item where it is and schedules it itself from then on.
  **Unlink** (Settings) stops the bridge, keeping or deleting the stubs; Link existing
  can link the deck again either way.
- Works with any preset: steps, retention and FSRS parameters are yours to change.
- Master+ is untested with the bridge: setup and the item panels warn when it's on.
