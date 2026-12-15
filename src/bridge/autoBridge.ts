/**
 * Bridging new lessons automatically (Settings, per item type).
 *
 * A lesson quiz starts with `POST /learn/quiz`, whose response lists its items
 * (the page hook reports them); each lesson answer then goes through
 * `POST /reviews/{id}/update` like a review answer and makes the review active
 * (tested 2026-12-11 on を機に: stage 0 → 1, due a few hours later).
 *
 * A new lesson has no history to copy, so its stub starts as a new card. You
 * read the write-up before the lesson quiz, so the card first gets Again (the
 * write-up), then Again for each miss in the lesson quiz (counted in the page:
 * lessonMisses.ts), then the lesson answer Bunpro records (Good). What Again →
 * Good does depends on the preset's learning steps: with the one step a new
 * preset gets, Good graduates the card and the item is parked to its date;
 * with no steps, FSRS keeps it in same-day learning until a Bunpro review.
 * Forwarding calls bridgeLesson for answers without a stub, so the lesson
 * answer isn't forwarded twice; a marker (sending.ts) keeps a retry that finds
 * the new stub from sending the grades again.
 */
import { addStubNote, findStub } from "@/anki/stubs";
import type { LessonItem } from "@/bunpro/answers";
import { fetchReview, type Item } from "@/bunpro/items";
import { takeLessonMisses } from "@/bunpro/lessonMisses";
import { isReviewableType } from "@/bunpro/reviews";
import {
    deleteSending,
    type Lesson,
    loadAutoBridge,
    loadLink,
    saveSending,
} from "@/storage";
import { notify } from "@/ui/notice";

import { followAnki } from "./repark";
import { giveGrades } from "./sending";

/** Items of the lesson quizzes loaded in this tab, by review ID. */
const lessons = new Map<number, Item>();

export function rememberLessons(items: LessonItem[]): void {
    for (const l of items) {
        if (!isReviewableType(l.type)) continue;
        lessons.set(l.reviewId, {
            type: l.type,
            id: l.id,
            title: l.title,
            slug: l.slug,
        });
    }
}

/**
 * The lesson item answered as `reviewId`, with the misses counted in this
 * tab, if it's from a lesson quiz loaded here; taken when its answer is
 * captured, so the answer carries it to whichever tab sends it.
 */
export function takeLesson(reviewId: number): Lesson | undefined {
    const item = lessons.get(reviewId);
    if (!item) return undefined;
    lessons.delete(reviewId);
    return { ...item, misses: takeLessonMisses(item.type, item.id) };
}

/**
 * Bridges a lesson item after its answer, if its type is switched on.
 * `answerKey` and `onTaken` are the waiting answer's, as for applyToStub.
 */
export async function bridgeLesson(
    reviewId: number,
    correct: boolean,
    lesson: Lesson | undefined,
    options: { answerKey?: string; onTaken?: () => void } = {},
): Promise<void> {
    const link = loadLink();
    if (!lesson || !link || !loadAutoBridge()[lesson.type]) return;
    const { misses: missed, ...item } = lesson;
    const label = correct ? "Good" : "Again";
    try {
        const review = await fetchReview(item);
        if (!review || review.id !== reviewId) return; // not active (yet)
        if (await findStub(link, item)) return;
        const { cardId } = await addStubNote(link, item, review);
        // The write-up, each miss, then the answer Bunpro recorded.
        const answers: [1 | 3, string][] = [
            [1, "the write-up's Again"],
            ...Array.from({ length: missed }, (): [1 | 3, string] => [
                1,
                "a lesson miss's Again",
            ]),
            [correct ? 3 : 1, `the lesson's ${label}`],
        ];
        const grades = answers.map(([ease]) => ease);
        // The card exists only now, so the marker can't be written sooner.
        saveSending(cardId, {
            at: Date.now(),
            grades,
            counts: null,
            ...(options.answerKey ? { answerKey: options.answerKey } : {}),
        });
        const taken = await giveGrades(cardId, grades, options.onTaken);
        // Settled once the waiting answer is gone (onTaken): until then, a
        // retry that finds the new stub must not send the grades again.
        deleteSending(cardId);
        const refused = answers[taken];
        if (refused) {
            notify(
                "warn",
                `${item.title}: bridged as a new card, but Anki refused ${refused[1]}.`,
            );
            return;
        }
        const result = await followAnki(
            { name: item.title, cardId, item },
            reviewId,
            `Again (write-up) → ${missed > 0 ? `Again ×${missed} (misses) → ` : ""}${label}`,
            correct,
        );
        notify("ok", `${item.title}: new lesson bridged, ${result}`);
    } catch (error) {
        notify(
            "warn",
            `${item.title}: couldn't bridge the new lesson (${String(error)}). Bridge it from its page.`,
        );
    }
}
