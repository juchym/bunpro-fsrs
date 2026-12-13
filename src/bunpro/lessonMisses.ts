/**
 * Misses in lesson quizzes. A lesson quiz sends only the final, correct answer
 * (`POST /reviews/{id}/update`, tested 2026-12-11); misses stay in the page.
 * Bunpro mirrors the quiz state on a hidden `#quiz-metadata-element` as
 * `data-meta-*` attributes (as Better Bunpro reads it): after a wrong submit
 * `is-post-attempt` is "true" and `is-correct` "false"; moving on raises
 * `total-submissions-count`. An undone attempt never raises it, so a miss is
 * counted only when the count goes up after a wrong attempt.
 */
import type { ReviewableType } from "./reviews";
import { pageRoot } from "@/util";

const TYPES: Record<string, ReviewableType> = {
    grammar_point: "GrammarPoint",
    vocab: "Vocab",
};

/** Misses per item ("GrammarPoint:994"), for this tab's lesson quizzes. */
const misses = new Map<string, number>();

let lastAttempt: { key: string; correct: boolean } | null = null;
let lastTotal: { session: string; total: number } | null = null;

function read(el: Element) {
    const meta = (name: string) => el.getAttribute(`data-meta-${name}`);
    if (meta("loc") !== "learn") return;
    let key: string | null = null;
    try {
        const info = JSON.parse(meta("info") ?? "null") as {
            id?: number;
            type?: string;
        } | null;
        const type = info?.type ? TYPES[info.type] : undefined;
        if (type && info?.id) key = `${type}:${info.id}`;
    } catch {
        key = null;
    }
    if (key && meta("is-post-attempt") === "true") {
        lastAttempt = { key, correct: meta("is-correct") === "true" };
    }
    const session = meta("session-id") ?? "";
    const total = Number(meta("total-submissions-count") ?? NaN);
    if (!Number.isFinite(total)) return;
    if (
        lastTotal?.session === session &&
        total > lastTotal.total &&
        lastAttempt &&
        !lastAttempt.correct
    ) {
        misses.set(lastAttempt.key, (misses.get(lastAttempt.key) ?? 0) + 1);
        lastAttempt = null;
    }
    lastTotal = { session, total };
}

export function watchLessonMisses(): void {
    const start = () => {
        new MutationObserver((records) => {
            for (const r of records) {
                const el =
                    r.type === "attributes"
                        ? (r.target as Element)
                        : document.getElementById("quiz-metadata-element");
                if (el?.id === "quiz-metadata-element") read(el);
            }
        }).observe(document.documentElement, {
            subtree: true,
            childList: true,
            attributes: true,
            attributeFilter: [
                "data-meta-is-post-attempt",
                "data-meta-total-submissions-count",
            ],
        });
    };
    if (pageRoot()) start();
    else document.addEventListener("DOMContentLoaded", start, { once: true });
}

/** Misses counted for the item in this tab's lesson quizzes (and forgets them). */
export function takeLessonMisses(type: ReviewableType, id: number): number {
    const key = `${type}:${id}`;
    const n = misses.get(key) ?? 0;
    misses.delete(key);
    return n;
}
