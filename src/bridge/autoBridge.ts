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
 * The lesson answer is queued with those answers (lessonAnswers), the first
 * carrying the lesson. If forwarding finds no stub for it, bridgeLesson makes
 * one; either way every answer is then sent like any other, with the counts
 * Bunpro has.
 */
import { addStubNote, findStub } from "@/anki/stubs";
import type { LessonItem } from "@/bunpro/answers";
import { fetchReview, type Item, type ReviewState } from "@/bunpro/items";
import { takeLessonMisses } from "@/bunpro/lessonMisses";
import { isReviewableType } from "@/bunpro/reviews";
import {
    type AnkiLink,
    type Lesson,
    loadAutoBridge,
    type StoredAnswer,
} from "@/storage";
import { notify } from "@/ui/notice";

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
 * The answers a lesson answer stands for, in order: the write-up's Again, an
 * Again for each quiz miss, then the answer Bunpro recorded. `at` is the
 * recorded answer's; the others are a millisecond apart just before it, so they
 * sort first and in order. The first carries the lesson; the others say
 * they're part of one.
 */
export function lessonAnswers(
    reviewId: number,
    lesson: Lesson,
    correct: boolean,
    at: number,
): StoredAnswer[] {
    const grades: (1 | 3)[] = [
        1,
        ...Array<1>(lesson.misses).fill(1),
        correct ? 3 : 1,
    ];
    return grades.map((grade, i) => ({
        reviewId,
        grade,
        at: at - (grades.length - 1 - i),
        ...(i === 0 ? { lesson } : { fromLesson: true }),
    }));
}

/**
 * Makes the stub of a lesson item that has none, if its type is switched on;
 * the review it was made from, or null if nothing was made (the warning for a
 * failure is shown here).
 */
export async function bridgeLesson(
    link: AnkiLink,
    reviewId: number,
    lesson: Lesson,
): Promise<ReviewState | null> {
    if (!loadAutoBridge()[lesson.type]) return null;
    const { misses: _, ...item } = lesson;
    try {
        const review = await fetchReview(item);
        if (!review || review.id !== reviewId) return null; // not active (yet)
        if (await findStub(link, item)) return null;
        if (review.fsrs) {
            notify(
                "ok",
                `${item.title}: not bridged, because Bunpro schedules it with its own FSRS.`,
            );
            return null;
        }
        await addStubNote(link, item, review);
        return review;
    } catch (error) {
        notify(
            "error",
            `${item.title}: couldn't bridge the new lesson (${String(error)}). Bridge it from its page.`,
        );
        return null;
    }
}
