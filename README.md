# Bunpro FSRS

A Tampermonkey userscript that lets Anki's FSRS schedule your Bunpro reviews.
You keep reviewing on bunpro.jp. Each bridged item has a stub card in Anki that gets your
answers, and the script moves the item on Bunpro to match the date Anki gives the card.

Feedback and bug reports are welcome.

## Install

You need a desktop browser with [Tampermonkey](https://www.tampermonkey.net/), and Anki with
[AnkiConnect](https://ankiweb.net/shared/info/2055492159).

Open `bunpro-fsrs.user.js` from the
[latest release](https://github.com/juchym/bunpro-fsrs/releases/latest) and let Tampermonkey
install it.

**Before you start,** back up your Anki collection (File → Create Backup), and try a few items
before bridging a whole deck. The script can't undo its stage changes on Bunpro.

## Use

1. **Set up.** Start Anki and close its Browser and editor windows. On bunpro.jp, click the
   status icon in the bottom-left corner, then _Settings_. _Create new_ makes a deck, a preset
   and a note type for the stubs; _Link existing_ links a deck you set up before.
2. **Bridge items.** On a grammar, vocab or deck page, click the status icon, then the link
   icon next to it. A deck page bridges every item of the deck you've started. New lessons can
   be bridged automatically: turn that on in Settings.
3. **Review on bunpro.jp as usual,** with Anki running.

The status icon shows whether the script is in sync, and whether there are unread warnings.
The _Log_ tab in Settings lists every answer sent and every item moved, and why.

## The rules

Anki decides the schedule and Bunpro follows. While a bunpro.jp tab is open, the script keeps
these true for every bridged item:

1. An item that isn't new in Anki is in your Bunpro reviews.
2. An item that is new in Anki isn't in your Bunpro reviews.
3. Every answer Bunpro has counted has reached Anki.
4. An item due in Anki is due on Bunpro.
5. An item not due in Anki isn't due on Bunpro.
6. An item is at the Bunpro stage that matches its Anki interval.

Most differences are put right within a minute, the rest within an hour. The sync button in
Settings checks everything at once. [How it works](docs/how-it-works.md) has the details and the
exceptions.

Anki's interval usually falls between two Bunpro stages, so you choose in Settings which one
to use. It matters mostly if the script stops running:

- _Later_ (the default): the longer stage. Items come back around Anki's date or later.
- _Earlier_: the shorter stage. Items come back around Anki's date or earlier. The script
  changes more on Bunpro this way.

## Things to know

- **Answers wait for Anki.** If Anki isn't running, they're kept in the browser and sent later.
- **Don't study the stub deck in Anki.** Its cards are only there for FSRS. You can change its
  preset as you like.
- **To start an item over, reset its card in Anki.** It comes back as a lesson on Bunpro. A
  reset on Bunpro doesn't last, as the script goes back to Anki's schedule.
- **To stop studying an item, unbridge it first.** If you only remove it from your reviews on
  Bunpro, the script adds it back. Click the crossed-out link icon on its page,
  then _Unbridge…_. This deletes the stub and its review history.
- **Reviews on other devices are experimental.** The script tries to recover those answers from
  what Bunpro keeps, when bunpro.jp is next open in this browser. They reach Anki late, and some
  may be lost or incomplete, such as repeated misses. For the best results, review in this
  browser. You can turn this off on the _Experiments_ tab of Settings;
  [the details are here](docs/how-it-works.md#answers-from-elsewhere). Other devices show Bunpro's
  own schedule until the script has run.
- **Items may be due up to a day early right after bridging,** because Bunpro's day can start
  before Anki's. To avoid it, set _Next day starts at_ to 3 in Anki's preferences if your Bunpro
  uses daily review timing.
- **Items that Bunpro schedules with its own FSRS can't be bridged.**

## If you stop using it

1. With Anki running, press the sync button in Settings, so no answer is left behind.
2. Press _Unlink…_ in Settings, then remove the script from Tampermonkey.

Your items go on from the stage and date they have on Bunpro. The stubs and their history stay
in Anki, so you can link the deck again later.

With _Later_, items with an Anki interval over 176 days are at Master on Bunpro, and may not come
back unless you use Master+. To keep reviewing them, switch to _Earlier_ and press the sync button
before you unlink. Those over 730 days stay at Master.

## How it's tested

The script changes your data on Bunpro and in Anki, so it's tested on every change against
simulated versions of both, and by hand against the real ones before a release. It still relies
on Bunpro's internal API, which can change without notice; if the data it reads no longer looks
right, it stops syncing and says so, though it can't recognise every change.

It's developed and used in Zen (based on Firefox) on Linux. Other setups are less tested, and
Bunpro's mobile apps aren't tested at all.

## Upgrading from before 1.0

Rename a field in Anki first: see
[the steps in the changelog](CHANGELOG.md#upgrading-from-before-10).

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md).
