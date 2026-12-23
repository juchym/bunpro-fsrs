# Changelog

## Unreleased

- A lesson of an item that is already bridged (after resetting its card in Anki, say) is
  now handled like any lesson: the stub gets Bunpro's counts, which don't hold the lesson's
  misses against you, and the messages say "Again (write-up)" and "Again (miss)". Before,
  the stub could count a miss until the next full check.
- An answer that Bunpro's page reports twice is sent to Anki once. Before, a second Good
  put the stub ahead of Bunpro, and the next check took that for a reset on Bunpro and sent
  answers you never gave; a second Again shortened the card's next interval. Now a lower
  answer count on Bunpro is a reset only if Bunpro started the review over since the item
  was bridged; otherwise it is just recorded.
- Answers ignored because their Experiments switch was off can still be sent to Anki, with
  the Recover button on their entry in Settings → Log, unless the item changed since.
- Items Bunpro schedules with its own FSRS are left to Bunpro: they can't be bridged, and a
  bridged one that switches to it is no longer moved, removed or added back there; it is
  reported once, so you can unbridge it.
- A problem of an item due on Bunpro but not in Anki is told once, not again every minute.
- Escape closes Settings, and keys typed there no longer trigger Bunpro's shortcuts (a digit
  typed during a review session could have graded a review).
- Closing Settings opened from the status icon returns keyboard focus to the icon.
- The script's panels follow the dark theme on Bunpro's older pages too (such as the review
  settings).
- Each sync check now writes one debug line to the browser console (what started it, what
  kind it was and what it found), to diagnose late moves.
- A status icon in the bottom-left corner shows whether the script is syncing, synced,
  can't reach Anki (or isn't linked), or has unread warnings or errors. Drag it anywhere
  (Settings can reset its position); click it to slide out Settings and, on item and deck
  pages, the bridge button (icons; the button opens and closes its panel beside the status
  icon), which no longer sit on the page by themselves; a green dot on the status icon marks
  a bridged item, a red one a bridge button that failed. Settings now has General,
  Experiments and Log tabs; click outside Settings, or the × in its corner, to
  close it. Messages are no
  longer shown on the page: they are listed in Settings → Log (the last 200,
  shared by all tabs) and go to the console.
- An item at stage 0 that Anki has due but Bunpro doesn't is made due (raised to stage 1,
  then lowered to 0). Before, it was only reported.
- A Master+ item that Bunpro brings back before Anki wants it is set to Master again (lowered
  to stage 11, then raised to 12), which restarts its Master+ date. Before, it was only
  reported.
- An item whose card is new in Anki (reset there) is now removed from your Bunpro reviews, and
  comes back as a Bunpro lesson, instead of being reset to stage 0. An item removed from
  your Bunpro reviews while Anki still schedules it is added back (parked at its stage
  unless Anki is due for it) and reported; to stop studying an item, unbridge it.
- Starting a review session on this computer first makes Bunpro's due items match Anki's
  (waiting up to 5 seconds), so the session holds what Anki has due.
- While a sync runs, Bunpro's page waits (up to 3 seconds) before reading its due counts,
  so the review button shows the counts after the sync.
- Bridging an item reads it from Bunpro again first: a stage changed on the page or
  elsewhere since the panel opened is no longer bridged from the old one (you are asked
  to confirm the new plan, with a note of what changed). The panel follows changes made on Bunpro's page, and opening
  or returning to an item's page checks its bridged item against Anki at once.
- A new Settings choice, Bunpro stage for an item not due in Anki: Later (the default) or
  Earlier. Later puts it at the lowest stage at least as long as Anki's interval; Earlier,
  at the highest stage no longer, so Bunpro shows it early rather than late if the bridge
  stops, at the cost of more moves on Bunpro while it runs. A change applies at the next
  full check.
- The Bunpro stage now follows Anki's interval: the lowest stage at least as long, and
  Master past 176 days. If the bridge stops, Bunpro schedules items about as Anki would.
  Items already bridged are moved at the next full check. Items in a (re)learning step
  are no longer moved after an answer.
- Suspended and buried items are now kept from being due on Bunpro too, like any item
  that isn't due in Anki. An item in a (re)learning step in Anki isn't moved on Bunpro
  until Anki's step is due. The 70-minute look-ahead is gone: the review queue watch
  moves an item within a minute of Bunpro releasing it.
- Actions on Bunpro's page (reset, set stage) are followed at once: the bridged items
  they change are checked against Anki right away, instead of at the hourly full check.
- Changes made elsewhere (another device or browser: reset, master, set stage, add
  again) are followed within a minute, not at the hourly full check: the script watches
  Bunpro's review queue, and checks the bridged items due on Bunpro that Anki doesn't
  want yet. This also moves an item that Bunpro releases before Anki wants it (3 AM with
  daily timing, before Anki's 4 AM) within a minute, not at the hourly full check.
- Answers given elsewhere are found at the next sync, without waiting two minutes: an
  answer given here is marked before Bunpro counts it, and the mark goes when the
  answer is queued, so a sync can't take it for one given elsewhere. A mark left by a
  closed tab is ignored.
- Each answer sent to Anki gets its own notice ("Again → relearning, next step 2:48
  PM"), also within a run found by syncing or made by a lesson. The Bunpro item follows only the last of them. A lesson
  is first told as "new lesson bridged.".
- Answers given elsewhere are told in one notice for each source they were recovered
  from (the last session, the last 24 hours, older than 24 hours): the reviews
  recovered from Bunpro (Correct or Missed), what that source loses (exact times,
  repeated misses), and the answers sent to Anki with their grades. Reviews older than
  24 hours say how many were Missed, and past 100 reviews of an item that the count
  may not be accurate. A source whose Experiments switch is off is told as detected
  and ignored, also when that leaves nothing to send. The notice for misses still in
  a wrap-up (from a review started on another device) says their exact times are
  unknown, and is shown once also when the wrap-up switch is off. The answers sent are
  told one by one after these.
  The fourth Experiments switch is now called "Recover answers older than 24 hours".
- Long sync notices show the first three items and say how many more; the full list
  is in the browser console.
- An answer is no longer held back while Anki has a deck's study screen open ("not at
  top of queue"): it's sent again at once, which Anki accepts.
- Bridged items are parked at a stage close to Anki's interval instead of the lowest
  stage that reaches Anki's date, so Bunpro's stage reflects the item again (and Bunpro's
  own schedule stays close if the bridge stops). They're still never shown before Anki
  wants them. The "Moved" notice shows each item's stage and Anki's date.
- Experiments in Settings: four switches, all on, for the ways answers given elsewhere
  are recovered (unfinished wrap-ups, the last session, the last 24 hours, older
  answers). One off means the answers it recovers aren't sent to Anki; Anki keeps its
  schedule, and the notice says how many weren't sent.
- The last session is now read alongside the last 24 hours (before, only if they were
  empty), so each answer's source is known.
- Misses given elsewhere during a wrap-up are no longer dated by the review's last
  change (it moves with anything that touches the review) but just before the moment
  they were found.
- Notices in the bottom-left corner stay until closed (a close button on each, and
  "Dismiss all" when there are several) instead of vanishing after a few seconds.
  Every notice is shown, even when it reads the same as one still up; a retry warning
  ("Answer not sent to Anki yet", "Anki refused …", "written by a newer version") is
  told once until it is resolved, not on every retry.
- A miss given on another device is no longer lost when the item was also answered here
  before the next sync. Before, the sync took the newest answer in Bunpro's history for
  the one it lacked, which was the one given here, and sent its grade again. Now the
  history is matched against Anki's review log.
- Misses given elsewhere during a wrap-up now reach Anki at the next sync (once the item
  has been unchanged for 2 minutes), not only when a review page opens here.
- Deleting a stub in Anki while a sync runs no longer makes that sync fail.
- An item in the middle of its wrap-up on Bunpro (a miss given, the re-ask not passed
  yet, also if left unfinished) is no longer moved by a sync. Before, a relearning step
  longer than Anki's learn-ahead limit let a sync re-park it mid-wrap-up.
- Answers given after resetting an item on Bunpro (before a sync) now reach Anki. Before,
  Bunpro's lower counts were just adopted and those answers were lost. A reset on Bunpro
  is reported once; Anki keeps its schedule (reset the stub in Anki to start over).
- The stub's counts no longer run ahead of Bunpro's after an answer given here: a miss
  changes nothing until its wrap-up is passed, then counts as one answer and one miss.
- Misses given on another device that are still in wrap-up now reach Anki when a review
  page opens here, one Again each, so FSRS hears every miss (before, finishing the
  wrap-up in the browser sent Anki only the Good). A miss heard here and finished
  elsewhere no longer reaches Anki twice.
- Waiting answers are no longer dropped after a day. Before, they were dropped and then
  found again by syncing as answers given elsewhere, with a less exact grade and a false
  warning. Now they wait until Anki takes them. An answer that can't be sent for one item
  (its stub was written by a newer script, or its card is open in Anki's reviewer) no
  longer holds up the answers of other items.
- Answers given on another device or browser within the last 24 hours (or the last
  session, if there was nothing in them) are now sent to Anki one by one, as given: a
  miss as Again, then Good, a correct answer as Good, using Bunpro's history. Before,
  all of them reached Anki as one answer. Answers older than that, and any case where
  the history can't be read, are still sent as one, worked out from the totals. The
  notice lists what was sent.
- Answers found by syncing (given on another device) and a new lesson's answers now wait
  in the same queue as answers given here, one grade at a time: if Anki is closed or
  refuses one, it's retried on the next sync or page load, and a closed tab loses nothing.
  Several answers for one item in a row (a miss and its wrap-up, a lesson's write-up,
  misses and answer) move the Bunpro item once and give one notice, after the last.
- A bridged item can be started over from Anki: reset its stub card there (Browse → Cards →
  Reset) and the script resets the item on Bunpro (stage 0, due now). Before, a new stub
  was ignored and the item kept its old stage and schedule.
- An answer is no longer sent to Anki twice when Anki's reply is lost, the tab closes
  mid-send, or recording the counts fails. Each send leaves a marker in the browser's
  storage until it's settled; a leftover marker is checked against Anki's review log
  (on the next send to that stub, or the next sync), which says how many answers Anki
  took.
- The waiting answers and the send markers now live in bunpro.jp's IndexedDB (database
  `bunpro-fsrs`) instead of Tampermonkey's storage, which keeps a copy per tab that can lag
  behind another tab's writes. Every tab sees the others' writes at once, so a tab taking
  over the forwarding lock no longer waits 100 ms. Answers waiting from 0.2.4 are moved
  over on load. The link and settings stay in Tampermonkey's storage. Clearing bunpro.jp's
  site data now drops the waiting answers (syncing finds them again as answers given
  elsewhere). Where the browser won't give the script IndexedDB, you get a warning and
  answers can't be queued.
- **Breaking:** the stub's state field is renamed from `BunproCounts` to `BridgeState` and
  holds versioned JSON (`{"v":1,...}`). Upgrading needs a manual rename in Anki: see
  "Upgrading from before 1.0" in the README. A stub whose state was written by a newer
  version of the script is left alone: syncing skips it and its answers wait, with a
  warning to update the script.
- Answering in two tabs at once no longer loses an answer: each waiting answer is stored on
  its own, and answers waiting from before are moved over on load.
- For development, the header gains a grant (`GM_deleteValue`), so reinstall the dev script
  after `pnpm dev`.
- Syncing is split into detecting events (pure, unit-tested on its own) and handling them;
  the events are named in `src/bridge/events.ts`. No change in behaviour.
- `pnpm test:anki` (opt-in, not part of `pnpm verify`): runs AnkiConnect scenarios against a
  throwaway Anki that it starts itself, and against the test fake, to catch the fake drifting
  from the real thing.
- README: shorter "Things to know", updated for 0.2.4 (the interval modifier is used;
  Bunpro's 3 AM applies only with daily timing), and notes that auto-bridged lessons
  ignore a deck's Default Progress Level.
- Releases run the same check as every push (`pnpm verify`, now including Prettier and
  100% coverage) before publishing, instead of a copy of its steps. `pnpm format` is
  split into `format:check` and `format:write`; Prettier skips `pnpm-lock.yaml` and reads
  only `.gitignore` and `.prettierignore`, so the checks also run in a git worktree.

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
