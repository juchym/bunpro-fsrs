/** What the script keeps in Tampermonkey's storage, and the link-changed event. */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { resetWorld, world } from "./fakes/world";

let st: typeof import("@/storage");
const LINK = {
    deckId: 1,
    deckName: "Bunpro",
    noteTypeId: 2,
    noteTypeName: "Bunpro stub",
    linkedAt: "2026-12-11T00:00:00.000Z",
};

beforeEach(async () => {
    resetWorld();
    vi.resetModules();
    st = await import("@/storage");
});

describe("the link", () => {
    it("tells every listener when it changes, unless asked not to", () => {
        const heard: string[] = [];
        const stop = st.onLinkChanged(() => heard.push("a"));
        st.onLinkChanged(() => heard.push("b"));
        st.saveLink(LINK);
        expect(heard).toEqual(["a", "b"]);
        st.saveLink(LINK, { quiet: true });
        expect(heard).toHaveLength(2);
        stop();
        st.clearLink();
        expect(heard).toEqual(["a", "b", "b"]);
    });

    it("forgets the answers still waiting when cleared", () => {
        st.saveLink(LINK);
        st.saveAnswer({ reviewId: 10, grade: 3, at: 1 });
        world().gm.set("pendingAnswers", [
            { reviewId: 11, correct: true, at: 1 },
        ]);
        world().gm.set("syncLastRun", 5);
        st.saveSending(100, { at: 1, grade: 3, counts: null });
        st.clearLink();
        expect(st.loadLink()).toBeNull();
        expect(st.loadAnswers()).toEqual([]);
        expect([...world().gm.keys()].sort()).toEqual([
            "ankiLink",
            "syncLastRun",
        ]);
    });
});

describe("waiting answers", () => {
    const lesson = {
        type: "Vocab" as const,
        id: 1,
        title: "a",
        slug: "a",
        misses: 2,
    };

    it("are stored one key each; saving reads and writes only its own", () => {
        st.saveAnswer({ reviewId: 10, grade: 3, at: 1 });
        const set = vi.spyOn(world().gm, "set");
        const get = vi.spyOn(world().gm, "get");
        st.saveAnswer({ reviewId: 20, grade: 1, at: 2, lesson });
        expect(set.mock.calls.map(([key]) => key)).toEqual(["answer:20:2"]);
        expect(get).not.toHaveBeenCalled();
        expect(world().gm.get("answer:20:2")).toEqual({
            v: 2,
            reviewId: 20,
            grade: 1,
            at: 2,
            lesson,
        });
    });

    it("keep what two tabs wrote at once, oldest first (ties by key)", () => {
        st.saveAnswer({ reviewId: 30, grade: 3, at: 5 });
        st.saveAnswer({ reviewId: 10, grade: 3, at: 5 });
        st.saveAnswer({ reviewId: 20, grade: 1, at: 1 });
        // The same review again, a moment later: its own key.
        st.saveAnswer({ reviewId: 10, grade: 3, at: 6 });
        expect(st.loadAnswers().map((a) => [a.reviewId, a.at])).toEqual([
            [20, 1],
            [10, 5],
            [30, 5],
            [10, 6],
        ]);
    });

    it("delete an unreadable entry, skip it and keep the rest", () => {
        st.saveAnswer({ reviewId: 10, grade: 3, at: 1 });
        world().gm.set("answer:11:1", { v: 1, reviewId: 11 });
        world().gm.set("answer:12:1", { reviewId: 12, grade: 3, at: 1 });
        world().gm.set("answer:13:1", {
            v: 1,
            reviewId: 13,
            grades: [],
            at: 1,
        });
        world().gm.set("answer:14:1", "garbage");
        // A version 1 entry with several grades can't have been heard here.
        world().gm.set("answer:15:1", {
            v: 1,
            reviewId: 15,
            grades: [1, 3],
            at: 1,
        });
        expect(st.loadAnswers()).toEqual([{ reviewId: 10, grade: 3, at: 1 }]);
        expect([...world().gm.keys()]).toEqual(["answer:10:1"]);
    });

    it("leave an entry from a newer script version alone", () => {
        st.saveAnswer({ reviewId: 10, grade: 3, at: 1 });
        const newer = { v: 3, reviewId: 12, shape: "unknown" };
        world().gm.set("answer:12:1", newer);
        expect(st.loadAnswers()).toEqual([{ reviewId: 10, grade: 3, at: 1 }]);
        expect(world().gm.get("answer:12:1")).toEqual(newer);
    });

    it("adopt a version 1 entry with its one grade", () => {
        world().gm.set("answer:10:1", {
            v: 1,
            reviewId: 10,
            grades: [1],
            at: 1,
            lesson,
        });
        world().gm.set("answer:11:2", {
            v: 1,
            reviewId: 11,
            grades: [3],
            at: 2,
        });
        expect(st.loadAnswers()).toEqual([
            { reviewId: 10, grade: 1, at: 1, lesson },
            { reviewId: 11, grade: 3, at: 2 },
        ]);
    });

    it("keep what syncing found: Bunpro's state, its hour and how many answers", () => {
        const review = {
            id: 10,
            item: { type: "Vocab" as const, id: 1 },
            streak: 3,
            nextReview: null,
            timesStudied: 5,
            accuracy: 80,
            recurringMastered: false,
            updatedAt: 7,
        };
        st.saveAnswer({
            reviewId: 10,
            grade: 3,
            at: 1,
            review,
            answeredHour: 5,
            found: { answered: 2, fromHistory: 1 },
        });
        expect(st.loadAnswers()).toEqual([
            {
                reviewId: 10,
                grade: 3,
                at: 1,
                review,
                answeredHour: 5,
                found: { answered: 2, fromHistory: 1 },
            },
        ]);
    });

    it("delete one answer, leaving the same review's others", () => {
        st.saveAnswer({ reviewId: 10, grade: 3, at: 1 });
        st.saveAnswer({ reviewId: 10, grade: 3, at: 2 });
        st.deleteAnswer({ reviewId: 10, grade: 3, at: 1 });
        expect(st.loadAnswers().map((a) => a.at)).toEqual([2]);
    });

    it("drop those of the given reviews, and only those", () => {
        st.saveAnswer({ reviewId: 10, grade: 3, at: 1 });
        st.saveAnswer({ reviewId: 10, grade: 1, at: 2 });
        st.saveAnswer({ reviewId: 20, grade: 3, at: 1 });
        st.dropAnswers(new Set([30]));
        expect(st.loadAnswers()).toHaveLength(3);
        st.dropAnswers(new Set([10]));
        expect(st.loadAnswers()).toEqual([{ reviewId: 20, grade: 3, at: 1 }]);
    });
});

describe("answers from the old shared list", () => {
    it("move to their own keys, then the list goes; invalid entries are dropped", () => {
        world().gm.set("pendingAnswers", [
            { reviewId: 10, correct: true, at: 2 },
            {
                reviewId: 20,
                correct: false,
                at: 1,
                lesson: {
                    type: "Vocab",
                    id: 1,
                    title: "a",
                    slug: "a",
                    misses: 1,
                },
            },
            { reviewId: "x", correct: true, at: 3 },
        ]);
        st.adoptLegacyAnswers();
        expect(world().gm.has("pendingAnswers")).toBe(false);
        expect(st.loadAnswers()).toEqual([
            {
                reviewId: 20,
                grade: 1,
                at: 1,
                lesson: {
                    type: "Vocab",
                    id: 1,
                    title: "a",
                    slug: "a",
                    misses: 1,
                },
            },
            { reviewId: 10, grade: 3, at: 2 },
        ]);
    });

    it("don't duplicate an answer already under its key, and can be repeated", () => {
        st.saveAnswer({ reviewId: 10, grade: 3, at: 2 });
        world().gm.set("pendingAnswers", [
            { reviewId: 10, correct: true, at: 2 },
        ]);
        st.adoptLegacyAnswers();
        st.adoptLegacyAnswers();
        expect(st.loadAnswers()).toEqual([{ reviewId: 10, grade: 3, at: 2 }]);
    });

    it("do nothing without a list, and drop one that isn't a list", () => {
        st.adoptLegacyAnswers();
        expect(world().gm.size).toBe(0);
        world().gm.set("pendingAnswers", "garbage");
        st.adoptLegacyAnswers();
        expect(world().gm.size).toBe(0);
    });
});

describe("send markers", () => {
    const sending = {
        at: 5,
        grade: 1 as const,
        counts: { studied: 6, misses: 1, forwardedAt: 4 },
        answerKey: "answer:10:4",
    };

    it("are stored one key per card, and read back", () => {
        st.saveSending(100, sending);
        st.saveSending(200, { at: 6, grade: 3, counts: null });
        expect(world().gm.get("sending:100")).toEqual({ v: 2, ...sending });
        expect(st.loadSending(100)).toEqual(sending);
        expect(st.loadSending(200)).toEqual({
            at: 6,
            grade: 3,
            counts: null,
        });
    });

    it("read as none for a card without one, writing nothing", () => {
        expect(st.loadSending(100)).toBeNull();
        expect(world().gm.size).toBe(0);
    });

    it("delete an unreadable one", () => {
        world().gm.set("sending:100", { v: 1, at: "yesterday" });
        world().gm.set("sending:200", "garbage");
        expect(st.loadSending(100)).toBeNull();
        expect(st.loadSending(200)).toBeNull();
        expect(world().gm.size).toBe(0);
    });

    it("adopt a version 1 one with its one grade, and drop one with several or none", () => {
        const counts = { studied: 6, misses: 0 };
        world().gm.set("sending:100", { v: 1, at: 5, grades: [3], counts });
        world().gm.set("sending:200", {
            v: 1,
            at: 5,
            grades: [1, 3],
            counts,
        });
        world().gm.set("sending:300", { v: 1, at: 5, grades: [], counts });
        expect(st.loadSending(100)).toEqual({ at: 5, grade: 3, counts });
        expect(st.loadSending(200)).toBeNull();
        expect(st.loadSending(300)).toBeNull();
        expect([...world().gm.keys()]).toEqual(["sending:100"]);
    });

    it("leave one from a newer script version alone", () => {
        const newer = { v: 3, shape: "unknown" };
        world().gm.set("sending:100", newer);
        expect(st.loadSending(100)).toBeNull();
        expect(world().gm.get("sending:100")).toEqual(newer);
    });

    it("delete one card's marker only", () => {
        st.saveSending(100, sending);
        st.saveSending(200, sending);
        st.deleteSending(100);
        expect(st.loadSending(100)).toBeNull();
        expect(st.loadSending(200)).toEqual(sending);
    });
});
