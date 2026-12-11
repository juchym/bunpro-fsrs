# Changelog

## Unreleased

- Project setup: Vite + vite-plugin-monkey, release workflow.
- Logs Bunpro review answers (not forwarded to Anki yet).
- Settings dialog (Tampermonkey menu → Settings) with Anki setup, "Create new" path:
  checks AnkiConnect access and FSRS, creates the deck, its preset (cloned, then one
  relearning step, no learning steps, daily limits 0, chosen retention) and the stub
  note type, verifies them and stores their IDs. Rolls back the deck and preset if a
  step fails before the note type exists.
- Anki setup, "Link existing" path: pick a deck (decks with stubs first); checks it
  holds one stub note type, looks up every stub's ReviewId on the signed-in Bunpro
  account (re-pointing stubs whose item got a new review), and checks the preset's
  relearning steps and daily limits. Then stores the IDs.
- The retention field starts with the cloned preset's retention.
- Bunpro API calls go through GM_xmlhttpRequest (`@connect api.bunpro.jp`).
- Bridge button on vocab pages (bottom left): reads the item and your review from
  Bunpro, previews the stub (stage interval, due day, replayed FSRS difficulty), and
  creates it in the linked deck. Shows "In Anki ✓" for bridged items and "Not in your
  reviews" otherwise. Stubs are tagged `bunpro-fsrs`.
- FSRS-6 difficulty replay and SM-2 ease inversion ported from wk_anki (identical
  results on 70 test cases).
- "In Anki ✓" opens the item's stats: Bunpro's stage, next review, reviews and accuracy
  next to the stub's state in Anki (interval, due day, stability, difficulty, today's
  recall). Before the first answer, stability and difficulty are what Anki will derive.
  Warns if the stub's ReviewId no longer matches the item's review.
- Answer forwarding: each answer Bunpro records for a bridged review goes to its stub
  (miss → Again, correct → Good; a wrap-up Good graduates the stub from relearning).
  One at a time, in order; if Anki can't take one (not running, card suspended, buried
  or open in Anki's reviewer) it waits in Tampermonkey's storage and is retried with the
  next answer or page load (dropped after a day). A notice in the bottom-left corner
  shows each result.
- The answer hook now runs in the page (injected script → DOM event), so it works in
  Firefox's userscript sandbox too. `@grant unsafeWindow` is no longer needed.
- Faster bridge button: requests run in parallel, the stub lookup takes one request
  fewer, and today's Anki day number is found once (cached until Anki's rollover)
  instead of a binary search per card. About 1.5 s instead of 4.7 s through
  Tampermonkey, where each AnkiConnect request takes 150–250 ms. Dev builds log each
  request's duration to the console.
- A new stub is due on the local calendar date of Bunpro's next review. Before, it was
  the Anki day that time falls in, which with daily Review Queueing Timing (reviews due
  at 3 AM, Anki's rollover at 4 AM) was one day early.
- Re-parking: after an answer leaves the stub in review, the Bunpro item moves to the
  lowest stage whose interval reaches Anki's due date, counted from now (raise; or drop
  one below and raise), then `next_review` is read back and raised once more if it's
  still before Anki's date. Nothing happens after a miss: the item is in Bunpro's
  wrap-up. The notice shows the new stage and next review. Interval modifier assumed 1.0.
- Making due: stubs due in Anki (review cards, not relearning, suspended or buried)
  whose Bunpro item isn't waiting yet are lowered one stage, which makes them due on
  Bunpro now. Runs on page load and navigation, at most every 2 minutes across tabs,
  and on every visit to the review page. Reload the review page to pick them up.
- "Check due items now" in the Tampermonkey menu, and in Settings with the time of the
  last check (shared by all tabs). A manual check skips the 2-minute limit and always
  reports: what it made due, "nothing due", "already due on Bunpro", or why it couldn't
  check (Anki not running, not linked). Automatic checks stay silent unless they change
  something.
- Grammar points: the bridge button also shows on `/grammar_points/{slug}` pages (item
  data from `/reviewables/grammar_point/{slug}`, same shape as vocab). Forwarding,
  re-parking and making due already worked per item type. Tested live on を機に: miss →
  Again (relearning, Bunpro untouched), wrap-up → Good → re-park, correct → Good →
  re-park, making due; alternate answers ("Great, but…") send nothing.
- Making due also skips the 2-minute limit on the dashboard and the session summary:
  with nothing due, Bunpro redirects `/reviews` there (to `/dashboard` before the script
  starts, or to `/summary` after). The notice there says to start a session.
- Items removed from Bunpro reviews (the record stays with `complete: false`) count as
  not in your reviews.
- The Master+ note in the item panels says "once mastered" below stage 12.
- Deck pages (`/decks/{code}/{slug}`): "Bridge deck to Anki" reads the deck's items
  (one request per unit) and your reviews of them, then shows how many are in your
  reviews, already in Anki and to bridge. Bridging creates the stubs in batches of 50
  (`multi` addNote, one `setDueDate` per distinct day count, `multi`
  setSpecificValueOfCard, read back; stubs that didn't stick are deleted and listed).
  A one-off, like mastering a deck on Bunpro: bridge again after learning more; items
  already in Anki are skipped. Tested on 文プロＵＩ: 867 items, 426 in reviews, summary
  in ~10 s, 426 stubs in ~23 s, all matching their plans.
- Bridge new lessons automatically (Settings, Grammar and Vocab checkboxes, off by
  default). The page hook reads each lesson quiz's items from `POST /learn/quiz`; when a
  lesson answer (`POST /reviews/{id}/update`, as for reviews) has no stub, the item gets
  one. A new lesson has no history to copy, so its stub is a new card answered Again
  (you read the write-up), Again per lesson-quiz miss, then Good. Lesson quizzes send
  only the final correct answer, so misses are counted from Bunpro's hidden
  `#quiz-metadata-element` (a wrong attempt counts once you move on; undone attempts
  don't). With the user's preset (no learning steps) the stub stays in learning, next
  step ~7 h (FSRS same-day steps), and the item is re-parked to stage 2 (8 h); with one
  learning step it graduates to 1 d. Tested on を機に:
  no misses → Again, Good (S 0.29, D 6.5); two misses → Again ×3, Good (S 0.14, D 9.5).
- Any preset: the bridge no longer reads or checks the deck's preset. After a miss it
  leaves Bunpro alone (Bunpro's wrap-up); after a correct answer it re-parks to when
  Anki next wants the stub, a review day or the time of a (re)learning step. Steps,
  retention and FSRS parameters are the user's; Create new sets defaults (3 min learning
  step, 10 min relearning step, daily limits 0). Notices show the time for re-parks under two days.
- Making due leaves items alone that Bunpro shows before Anki's day ends (its next
  rollover): new lessons and the 4 h and 8 h stages have stubs due today while Bunpro's
  review is hours away, and lowering them would cost a stage.
- Making due also covers (re)learning stubs: once a step is due in Anki (by time, within
  Anki's learn-ahead window), the item is made due on Bunpro unless Bunpro shows it by the
  step's time. Steps of a day or more follow the day rule. So Bunpro follows Anki whatever
  the preset's steps are.
- Making due polls: every minute while the Bunpro tab is visible, and when it becomes
  visible, besides page loads and navigation. The 2-minute limit across tabs is gone: a
  check is one Anki request when nothing is due, and Bunpro is asked only about stubs due
  in Anki. Hidden tabs don't poll.
- Unbridge an item: "Unbridge…" in the item's stats panel deletes its stub (with its
  Anki history) after a confirmation. Bunpro keeps the item at its current stage and
  next review, which re-parking already set to Anki's due date, and schedules it itself
  from then on; mastered items stay mastered. Answers still waiting for the stub are
  dropped.
- Unbridge a deck: the deck panel's summary counts the deck's items in Anki (started or
  not) and offers "Unbridge…", which deletes those stubs after a confirmation.
- Unlink (Settings): forgets the linked deck and any waiting answers, so forwarding and
  making due stop; either keeps the stubs (to link again later with Link existing) or
  deletes them all. The deck, preset and note type stay in Anki. Open item and deck
  panels update at once.
- Link existing accepts a deck with no stubs (e.g. after unlinking with "delete stubs")
  when exactly one note type in the collection has the stub fields.
- ESLint (`pnpm lint`): eslint-config-preact plus typescript-eslint's type-checked
  recommended rules for TypeScript, from `tools/eslint` (a workspace package with its own
  TypeScript 6.0; the project stays on TypeScript 7). Fixed what it found: list items
  without keys, a promise passed as the form's submit handler, an unneeded type
  assertion, and the item panel's effects now depend on a memoised loader.
- The item and deck buttons update as soon as Settings saves a link (no reload needed).
- Master+ warning (untested with the bridge): the setup checks (Create new, Link existing)
  note when Master+ is on for grammar or vocab, and the item panels note when the item
  itself is a Master+ review.
