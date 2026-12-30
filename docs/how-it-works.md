# How it works

The details behind the [README](../README.md): when the script checks, what it does, and where
the exceptions are.

## The rules

[Invariants](invariants.md) states them exactly, in order of importance; this is what they mean in
practice.

| #   | Rule                                                                        | If it isn't so, the script                                             | Within   |
| --- | --------------------------------------------------------------------------- | ---------------------------------------------------------------------- | -------- |
| 1   | An item that isn't new in Anki is in your Bunpro reviews.                   | adds it back                                                           | an hour  |
| 2   | An item that is new in Anki isn't in your Bunpro reviews.                   | removes it; it comes back as a lesson                                  | a minute |
| 3   | Every answer Bunpro has counted has reached Anki.                           | sends Anki the missing answers                                         | an hour  |
| 4   | An item due in Anki is due on Bunpro.                                       | lowers it to the stage of rule 6; in a (re)learning step, by one stage | a minute |
| 5   | An item not due in Anki isn't due on Bunpro.                                | sets the stage of rule 6                                               | a minute |
| 6   | An item not in a (re)learning step is at the stage its Anki interval gives. | sets that stage; a due item stays due                                  | an hour  |

Lowering an item is what makes it due on Bunpro, and setting a higher stage is what makes it not
due. So an item already at or below the right stage is raised first for rule 4, and one already
at the right stage is lowered first for rule 5.

## When it checks

- **Every minute:** the items due or new in Anki, and those due on Bunpro but not in Anki (among
  the first 500 in Bunpro's review queue). Most answers given elsewhere are found here, as their
  items are still due in Anki.
- **Every hour:** every bridged item. This also runs when you load a page if the last one is over
  an hour old, and when you press the sync button in Settings.
- **At once:** an item you reset, remove or set the stage of on its Bunpro page in this browser.
- **When you start a review session:** the due items are matched with Anki's first, so the
  session holds what Anki has due. The session waits up to 5 seconds for this; change that with
  _Pre-session sync timeout_ on the _General_ tab of Settings.

While a check runs, Bunpro's page waits up to 3 seconds before reading its due counts, so the
review button shows the counts after it. Browsers may slow the checks down in background tabs.

## Stages

Bunpro sets stages, not dates. Both settings count your interval modifier.

- _Later_: the lowest stage at least as long as Anki's interval, and Master past 176 days.
- _Earlier_: the highest stage no longer than Anki's interval, and Master from 730 days.

An item due in Anki is at stage 11 at most: making it due takes lowering it, and there's nothing
above Master to lower it from.

A stage's days count from when it's set. If Bunpro would bring an item back before Anki's due
date, the hourly check sets the stage again once that reaches Anki's date. This mostly happens
with _Earlier_, and after a wrap-up.

For this, the script assumes that Bunpro rounds down: to 3 AM in the time zone set on Bunpro with
daily review timing, and to the full hour with hourly timing. It can't read which one you use, so
it waits until both would fit.

If you use Master+, Bunpro brings a Master item back about 8 months after it gets there. If Anki
doesn't want it yet, the script sets it to Master again, which starts the 8 months over.

## When Bunpro's day starts before Anki's

With daily review timing, Bunpro releases items at 3 AM, while Anki's day starts at 4 AM by
default.

- An item released in between is moved away (rule 5) and made due again when Anki's day starts
  (rule 4).
- 3 AM still belongs to Anki's previous day, so a newly bridged item's first review may come up to
  a day before Bunpro's date. Right after you bridge a deck, the items Bunpro would release at the
  next 3 AM become due at once. After its first review, an item follows Anki's schedule.

Setting _Next day starts at_ to 3 in Anki's preferences avoids both.

## Exceptions

- An item in a learning or relearning step in Anki isn't moved by rules 5 and 6.
- An item with misses in an unfinished wrap-up on Bunpro isn't moved by rules 5 and 6 until the
  wrap-up is passed. Its misses still reach Anki.
- An item with an answer still on its way to Bunpro or Anki waits for the next check.
- An item Bunpro schedules with its own FSRS isn't moved. If a bridged item switches to it, the
  Log says so once: unbridge it. Until then, only answers given in this browser reach Anki.
- A suspended or buried stub counts as not due in Anki. Answers to its item aren't sent; the Log
  says so.
- A stub that was never scheduled in Anki (the tab closed while it was being made) is only
  reported. Unbridge the item and bridge it again.
- A stub last written by a newer version of the script is left alone, with a warning to update.

## New stubs

- **An item you bridge** starts from its Bunpro stage: the stub gets the stage's interval, Bunpro's
  next review date, and a difficulty worked out from the item's correct and missed answers. A
  mastered item gets its first review about one interval from now.
- **A lesson bridged automatically** starts as a new card. It gets Again for the write-up, Again for
  each miss in the quiz, then Good, and the item moves to Anki's date. The deck's Default Progress
  Level is ignored.

## Answers

Each miss is its own Again: missing an item several times in a wrap-up sends several, and passing
the wrap-up sends Good.

Answers Anki can't take yet wait in bunpro.jp's IndexedDB, even after you close the tab. If you
clear the site's data, the next checks find them the way they find answers given elsewhere. In the
rare case that Bunpro gives an item a new review ID, answers still waiting for it are dropped (not
seen in practice).

Each stub's `BridgeState` field holds Bunpro's answer and miss counts as the script last
recorded them. Higher counts on Bunpro mean that answers are missing in Anki. The script manages the field, so
don't edit it.

### Answers from elsewhere

This part is experimental: Bunpro doesn't keep everything Anki would need, so some of it is worked out.

Answers given on another device, or in a browser without the script, are recovered from what Bunpro
keeps:

| Source                                  | What reaches Anki                                      | What is lost                    |
| --------------------------------------- | ------------------------------------------------------ | ------------------------------- |
| Unfinished wrap-ups                     | an Again for each miss                                 | exact times                     |
| The last session and the last 24 hours  | each review: Good, or Again then Good if it was a miss | exact times and repeated misses |
| Older than that, from the item's totals | one review for all of them: a miss if any was missed   | exact times, number and order   |

- Bunpro files answers by the hour and lists misses first, so a miss and a correct answer to the
  same item from the same hour may reach Anki in the wrong order.
- Bunpro gives no miss count, only the accuracy in whole percent. Past 100 reviews of an item, the
  number of misses may be off.
- Each source has a switch on the _Experiments_ tab of Settings, all on by default. With one off, its answers
  don't reach Anki, and Anki keeps its schedule. You can still send them with _Recover_ on their entry
  in the Log, unless the item has changed since. With the wrap-ups switch off, a miss given elsewhere
  whose wrap-up you pass here reaches Anki as Good only.

They are dated when they're sent, as Anki can't take a backdated answer without rescheduling the
whole deck. The cost is small (FSRS-6's default parameters, 85% desired retention):

| Card (stability) | Sent late by | Next interval | Recall when it comes due |
| ---------------- | ------------ | ------------- | ------------------------ |
| Young (5 days)   | 3 days       | +13%          | 83.5%                    |
|                  | 7 days       | +27%          | 81.9%                    |
| Middle (20 days) | 7 days       | +8%           | 84.0%                    |
| Mature (60 days) | 14 days      | +5%           | 84.3%                    |

Sending them the same Anki day changes nothing, misses barely matter, and the next review corrects
the rest. Late dates do add noise for FSRS's optimizer, so prefer the browser if most of your answers
would be late.
