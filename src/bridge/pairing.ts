/**
 * Which of Bunpro's history entries Anki already has an answer for. Anki's
 * review log has every answer heard here and every one found earlier, each
 * taken at or after the moment it was given on Bunpro; Bunpro's history files
 * an answer under the hour it was passed. So an Anki answer can only be the
 * entry of its own hour or an older one.
 */
import type { ReviewRow } from "@/anki/stubs";
import type { HistoryEntry } from "@/bunpro/history";

/**
 * The entries (newest first) that no closed answer of Anki's log pairs with:
 * the answers Anki lacks. A closed answer is a row with ease above 1; it was
 * a miss if the row before it is an Again. Going from the newest, each pairs
 * with the newest free entry at or before its time, preferring one whose
 * result matches (`correct` is false for a miss); with no match it takes the
 * newest free one anyway. A row older than every entry pairs with nothing.
 *
 * The order only matters for data that can't happen (an Anki answer whose
 * result no entry has): when every answer has an entry of its result at or
 * before it, going from the oldest leaves the same entries unpaired, as an
 * answer's choices only grow with its time.
 *
 * Known gap: two answers to one item in the same hour, one here and one
 * elsewhere, with the same result can't be told apart (it doesn't matter
 * which is which); with different results they are paired by result.
 */
export function unpairedEntries(
    entries: readonly HistoryEntry[],
    rows: readonly ReviewRow[],
): HistoryEntry[] {
    const sorted = [...rows].sort((a, b) => a.id - b.id);
    const free = [...entries];
    const closed = sorted
        .map((row, i) => ({ id: row.id, ease: row.ease, prev: sorted[i - 1] }))
        .filter((row) => row.ease > 1)
        .reverse();
    for (const { id, prev } of closed) {
        const missed = prev?.ease === 1;
        const fits = free.filter((entry) => entry.hour <= id);
        const entry = fits.find((e) => e.correct === !missed) ?? fits[0];
        if (entry) free.splice(free.indexOf(entry), 1);
    }
    return free;
}
