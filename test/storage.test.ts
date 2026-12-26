/** What the script keeps: settings in Tampermonkey's storage, the queue in IndexedDB. */
import { IDBObjectStore } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { resetWorld, world } from "./fakes/world";

let st: typeof import("@/storage");
let db: typeof import("@/queueDb");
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
    db = await import("@/queueDb");
});

/** IndexedDB gone from the page, as where the browser refuses it. */
const withoutIndexedDb = () =>
    Object.defineProperty(globalThis, "indexedDB", { value: undefined });

const flight = { token: "a", reviewId: 10, tab: "t", at: 1 };

describe("the experiments", () => {
    const ALL_ON = {
        wrapups: true,
        lastSession: true,
        last24h: true,
        older: true,
    };

    it("are all on by default", () => {
        expect(st.loadExperiments()).toEqual(ALL_ON);
    });

    it("load back as saved", () => {
        st.saveExperiments({ ...ALL_ON, last24h: false });
        expect(st.loadExperiments()).toEqual({ ...ALL_ON, last24h: false });
    });

    it("are all on when what's stored is malformed", () => {
        world().gm.set("experiments", { wrapups: "no" });
        expect(st.loadExperiments()).toEqual(ALL_ON);
    });
});

describe("the keepStage switch", () => {
    it("is off by default, and when what's stored doesn't fit", () => {
        expect(st.keepStage.load()).toBe(false);
        world().gm.set("keepStageWhenDue", "yes");
        expect(st.keepStage.load()).toBe(false);
    });

    it("loads back as saved", () => {
        st.keepStage.save(true);
        expect(st.keepStage.load()).toBe(true);
    });

    it("leaves experiments saved without it as they were", () => {
        const saved = {
            wrapups: false,
            lastSession: true,
            last24h: false,
            older: true,
        };
        world().gm.set("experiments", saved);
        expect(st.loadExperiments()).toEqual(saved);
        expect(st.keepStage.load()).toBe(false);
    });
});

describe("the stage rule", () => {
    it("is Later by default, and when what's stored doesn't fit", () => {
        expect(st.stageRule.load()).toBe("later");
        world().gm.set("stageRule", "sooner");
        expect(st.stageRule.load()).toBe("later");
    });

    it("loads back as saved", () => {
        st.stageRule.save("earlier");
        expect(st.stageRule.load()).toBe("earlier");
    });
});

describe("the session hold", () => {
    it("is 5 s by default, and when what's stored doesn't fit", () => {
        expect(st.sessionHoldSeconds.load()).toBe(5);
        for (const value of ["10", 2.5, -1, 61]) {
            world().gm.set("sessionHoldSeconds", value);
            expect(st.sessionHoldSeconds.load()).toBe(5);
        }
    });

    it("loads back as saved, the ends of the range too", () => {
        for (const seconds of [0, 12, 60]) {
            st.sessionHoldSeconds.save(seconds);
            expect(st.sessionHoldSeconds.load()).toBe(seconds);
        }
    });
});

describe("the link", () => {
    it("tells every listener when it changes, unless asked not to", async () => {
        const heard: string[] = [];
        const stop = st.onLinkChanged(() => heard.push("a"));
        st.onLinkChanged(() => heard.push("b"));
        st.saveLink(LINK);
        expect(heard).toEqual(["a", "b"]);
        st.saveLink(LINK, { quiet: true });
        expect(heard).toHaveLength(2);
        stop();
        await st.clearLink();
        expect(heard).toEqual(["a", "b", "b"]);
    });

    it("forgets the answers and markers still waiting when cleared", async () => {
        st.saveLink(LINK);
        await st.saveAnswer({ reviewId: 10, grade: 3, at: 1 });
        world().gm.set("pendingAnswers", [
            { reviewId: 11, correct: true, at: 1 },
        ]);
        world().gm.set("syncLastRun", 5);
        await st.saveSending(100, { at: 1, grade: 3, counts: null });
        await st.saveInflight(flight);
        await st.clearLink();
        expect(st.loadLink()).toBeNull();
        expect(await st.loadAnswers()).toEqual([]);
        expect(await st.loadSending(100)).toBeNull();
        expect(await st.loadInflight()).toEqual([]);
        expect([...world().gm.keys()].sort()).toEqual([
            "ankiLink",
            "syncFailure",
            "syncIgnoredWrapups",
            "syncLastFull",
            "syncLastRun",
            "syncWarned",
        ]);
        expect(st.lastSyncRunAt.load()).toBe(0);
    });

    it("is gone even when the queue can't be cleared, and says so", async () => {
        st.saveLink(LINK);
        const heard: string[] = [];
        st.onLinkChanged(() => heard.push("a"));
        withoutIndexedDb();
        await expect(st.clearLink()).rejects.toThrow(/IndexedDB/);
        expect(st.loadLink()).toBeNull();
        expect(heard).toEqual(["a"]);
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

    it("are stored one entry each, under the answer's key", async () => {
        await st.saveAnswer({ reviewId: 10, grade: 3, at: 1 });
        await st.saveAnswer({ reviewId: 20, grade: 1, at: 2, lesson });
        expect(await db.allEntries("answers")).toEqual([
            ["answer:10:1", { v: 1, reviewId: 10, grade: 3, at: 1 }],
            ["answer:20:2", { v: 1, reviewId: 20, grade: 1, at: 2, lesson }],
        ]);
        expect(world().gm.size).toBe(0);
    });

    it("keep what two tabs wrote, oldest first (ties by key)", async () => {
        await st.saveAnswer({ reviewId: 30, grade: 3, at: 5 });
        await st.saveAnswer({ reviewId: 10, grade: 3, at: 5 });
        await st.saveAnswer({ reviewId: 20, grade: 1, at: 1 });
        // The same review again, a moment later: its own entry.
        await st.saveAnswer({ reviewId: 10, grade: 3, at: 6 });
        expect((await st.loadAnswers()).map((a) => [a.reviewId, a.at])).toEqual(
            [
                [20, 1],
                [10, 5],
                [30, 5],
                [10, 6],
            ],
        );
    });

    it("are seen at once by another tab, in both directions", async () => {
        vi.resetModules();
        const other = await import("@/storage");
        await st.saveAnswer({ reviewId: 10, grade: 3, at: 1 });
        expect(await other.loadAnswers()).toEqual([
            { reviewId: 10, grade: 3, at: 1 },
        ]);
        await other.deleteAnswer({ reviewId: 10, grade: 3, at: 1 });
        await other.saveSending(100, { at: 2, grade: 1, counts: null });
        expect(await st.loadAnswers()).toEqual([]);
        expect(await st.loadSending(100)).toEqual({
            at: 2,
            grade: 1,
            counts: null,
        });
    });

    it("delete an unreadable entry, skip it and keep the rest", async () => {
        await st.saveAnswer({ reviewId: 10, grade: 3, at: 1 });
        await db.putEntry("answers", "answer:11:1", { v: 1, reviewId: 11 });
        await db.putEntry("answers", "answer:12:1", {
            reviewId: 12,
            grade: 3,
            at: 1,
        });
        await db.putEntry("answers", "answer:14:1", "garbage");
        expect(await st.loadAnswers()).toEqual([
            { reviewId: 10, grade: 3, at: 1 },
        ]);
        expect((await db.allEntries("answers")).map(([key]) => key)).toEqual([
            "answer:10:1",
        ]);
    });

    it("leave an entry from a newer script version alone", async () => {
        await st.saveAnswer({ reviewId: 10, grade: 3, at: 1 });
        const newer = { v: 2, reviewId: 12, shape: "unknown" };
        await db.putEntry("answers", "answer:12:1", newer);
        expect(await st.loadAnswers()).toEqual([
            { reviewId: 10, grade: 3, at: 1 },
        ]);
        expect(await db.getEntry("answers", "answer:12:1")).toEqual(newer);
    });

    it("keep what syncing found: Bunpro's state, its hour and how many answers", async () => {
        const review = {
            id: 10,
            item: { type: "Vocab" as const, id: 1 },
            streak: 3,
            nextReview: null,
            timesStudied: 5,
            accuracy: 80,
            recurringMastered: false,
            updatedAt: 7,
            startedAt: 5,
            pendingMisses: 2,
            fsrs: true,
        };
        await st.saveAnswer({
            reviewId: 10,
            grade: 3,
            at: 1,
            review,
            found: { answered: 2, fromHistory: 1 },
        });
        expect(await st.loadAnswers()).toEqual([
            {
                reviewId: 10,
                grade: 3,
                at: 1,
                review,
                found: { answered: 2, fromHistory: 1 },
            },
        ]);
    });

    it("read answers stored before the review had a reset time", async () => {
        const { startedAt: _, ...old } = {
            id: 10,
            item: { type: "Vocab", id: 1 },
            streak: 3,
            nextReview: null,
            timesStudied: 5,
            accuracy: 80,
            recurringMastered: false,
            updatedAt: 7,
            startedAt: 0,
        };
        await db.putEntry("answers", "answer:10:1", {
            v: 1,
            reviewId: 10,
            grade: 3,
            at: 1,
            review: old,
        });
        expect(await st.loadAnswers()).toEqual([
            {
                reviewId: 10,
                grade: 3,
                at: 1,
                review: {
                    ...old,
                    startedAt: null,
                    pendingMisses: 0,
                    fsrs: false,
                },
            },
        ]);
    });

    it("read answers stored before the review had pending misses", async () => {
        const { pendingMisses: _, ...old } = {
            id: 10,
            item: { type: "Vocab", id: 1 },
            streak: 3,
            nextReview: null,
            timesStudied: 5,
            accuracy: 80,
            recurringMastered: false,
            updatedAt: 7,
            startedAt: null,
            pendingMisses: 2,
        };
        await db.putEntry("answers", "answer:10:1", {
            v: 1,
            reviewId: 10,
            grade: 3,
            at: 1,
            review: old,
        });
        expect(await st.loadAnswers()).toEqual([
            {
                reviewId: 10,
                grade: 3,
                at: 1,
                review: { ...old, pendingMisses: 0, fsrs: false },
            },
        ]);
    });

    it("read answers stored before the review had the FSRS flag", async () => {
        const old = {
            id: 10,
            item: { type: "Vocab", id: 1 },
            streak: 3,
            nextReview: null,
            timesStudied: 5,
            accuracy: 80,
            recurringMastered: false,
            updatedAt: 7,
            startedAt: null,
            pendingMisses: 0,
        };
        await db.putEntry("answers", "answer:10:1", {
            v: 1,
            reviewId: 10,
            grade: 3,
            at: 1,
            review: old,
        });
        expect((await st.loadAnswers())[0]?.review).toEqual({
            ...old,
            fsrs: false,
        });
    });

    it("delete one answer, leaving the same review's others", async () => {
        await st.saveAnswer({ reviewId: 10, grade: 3, at: 1 });
        await st.saveAnswer({ reviewId: 10, grade: 3, at: 2 });
        await st.deleteAnswer({ reviewId: 10, grade: 3, at: 1 });
        expect((await st.loadAnswers()).map((a) => a.at)).toEqual([2]);
    });

    it("drop those of the given reviews, and only those", async () => {
        await st.saveAnswer({ reviewId: 10, grade: 3, at: 1 });
        await st.saveAnswer({ reviewId: 10, grade: 1, at: 2 });
        await st.saveAnswer({ reviewId: 20, grade: 3, at: 1 });
        await st.dropAnswers(new Set([30]));
        expect(await st.loadAnswers()).toHaveLength(3);
        await st.dropAnswers(new Set([10]));
        expect(await st.loadAnswers()).toEqual([
            { reviewId: 20, grade: 3, at: 1 },
        ]);
    });
});

describe("answers from the old shared list", () => {
    it("move into the queue, then the list goes; invalid entries are dropped", async () => {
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
        await st.adoptLegacyAnswers();
        expect(world().gm.has("pendingAnswers")).toBe(false);
        expect(await st.loadAnswers()).toEqual([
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

    it("don't duplicate an answer already queued, and can be repeated", async () => {
        await st.saveAnswer({ reviewId: 10, grade: 3, at: 2 });
        world().gm.set("pendingAnswers", [
            { reviewId: 10, correct: true, at: 2 },
        ]);
        await st.adoptLegacyAnswers();
        await st.adoptLegacyAnswers();
        expect(await st.loadAnswers()).toEqual([
            { reviewId: 10, grade: 3, at: 2 },
        ]);
    });

    it("do nothing without a list, and drop one that isn't a list", async () => {
        await st.adoptLegacyAnswers();
        expect(world().gm.size).toBe(0);
        world().gm.set("pendingAnswers", "garbage");
        await st.adoptLegacyAnswers();
        expect(world().gm.size).toBe(0);
    });

    it("stay in the list while the queue can't be written", async () => {
        world().gm.set("pendingAnswers", [
            { reviewId: 10, correct: true, at: 2 },
        ]);
        withoutIndexedDb();
        await expect(st.adoptLegacyAnswers()).rejects.toThrow(/IndexedDB/);
        expect(world().gm.has("pendingAnswers")).toBe(true);
    });
});

describe("the in-flight markers", () => {
    it("load back as saved, and go by token", async () => {
        await st.saveInflight(flight);
        await st.saveInflight({ ...flight, token: "b" });
        expect((await st.loadInflight()).map((m) => m.token)).toEqual([
            "a",
            "b",
        ]);
        await st.deleteInflight(["a"]);
        expect(await st.loadInflight()).toEqual([{ ...flight, token: "b" }]);
    });

    it("delete an unreadable one", async () => {
        await st.saveInflight(flight);
        await db.putEntry("inflight", "b", { v: 1, token: 5 });
        expect(await st.loadInflight()).toEqual([flight]);
        expect((await db.allEntries("inflight")).map(([key]) => key)).toEqual([
            "a",
        ]);
    });

    it("leave one from a newer script version alone", async () => {
        const newer = { v: 2, shape: "unknown" };
        await db.putEntry("inflight", "b", newer);
        expect(await st.loadInflight()).toEqual([]);
        expect(await db.getEntry("inflight", "b")).toEqual(newer);
    });

    it("end with the answers saved, in one transaction", async () => {
        await st.saveInflight(flight);
        await st.saveAnswersAndEndFlight(
            [
                { reviewId: 10, grade: 1, at: 1 },
                { reviewId: 10, grade: 3, at: 2 },
            ],
            "a",
        );
        expect(await st.loadInflight()).toEqual([]);
        expect(await st.loadAnswers()).toHaveLength(2);
    });

    it("stay when the answers can't be saved", async () => {
        await st.saveInflight(flight);
        // The same key added twice in one transaction: the second is refused, which aborts it.
        vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
            this: IDBObjectStore,
            value: unknown,
            key?: IDBValidKey,
        ) {
            this.add(value, key);
            return this.add(value, key);
        });
        await expect(
            st.saveAnswersAndEndFlight(
                [{ reviewId: 10, grade: 3, at: 1 }],
                "a",
            ),
        ).rejects.toThrow(/IndexedDB/);
        vi.restoreAllMocks();
        expect(await st.loadInflight()).toEqual([flight]);
        expect(await st.loadAnswers()).toEqual([]);
    });
});

describe("send markers", () => {
    const sending = {
        at: 5,
        grade: 1 as const,
        counts: { studied: 6, misses: 1 },
        answerKey: "answer:10:4",
    };

    it("are stored one per card, and read back", async () => {
        await st.saveSending(100, sending);
        await st.saveSending(200, { at: 6, grade: 3, counts: null });
        expect(await db.getEntry("sending", 100)).toEqual({
            v: 1,
            ...sending,
        });
        expect(await st.loadSending(100)).toEqual(sending);
        expect(await st.loadSending(200)).toEqual({
            at: 6,
            grade: 3,
            counts: null,
        });
    });

    it("read as none for a card without one, writing nothing", async () => {
        expect(await st.loadSending(100)).toBeNull();
        expect(await db.allEntries("sending")).toEqual([]);
    });

    it("delete an unreadable one", async () => {
        await db.putEntry("sending", 100, { v: 1, at: "yesterday" });
        await db.putEntry("sending", 200, "garbage");
        expect(await st.loadSending(100)).toBeNull();
        expect(await st.loadSending(200)).toBeNull();
        expect(await db.allEntries("sending")).toEqual([]);
    });

    it("leave one from a newer script version alone", async () => {
        const newer = { v: 2, shape: "unknown" };
        await db.putEntry("sending", 100, newer);
        expect(await st.loadSending(100)).toBeNull();
        expect(await db.getEntry("sending", 100)).toEqual(newer);
    });

    it("delete one card's marker only", async () => {
        await st.saveSending(100, sending);
        await st.saveSending(200, sending);
        await st.deleteSending(100);
        expect(await st.loadSending(100)).toBeNull();
        expect(await st.loadSending(200)).toEqual(sending);
    });
});

describe("when IndexedDB can't be used", () => {
    const answer = { reviewId: 10, grade: 3 as const, at: 1 };
    const unusable =
        /^Can't store answers in this browser's storage \(IndexedDB\): /;

    it("says so where it isn't there at all", async () => {
        withoutIndexedDb();
        await expect(st.saveAnswer(answer)).rejects.toThrow(unusable);
        await expect(st.loadAnswers()).rejects.toThrow(unusable);
        await expect(st.loadSending(100)).rejects.toThrow(unusable);
    });

    it("says so where opening it fails, and tries again next time", async () => {
        // A newer script's database version: opening the older one is refused.
        await new Promise((done) => {
            const request = indexedDB.open("bunpro-fsrs", 2);
            request.onsuccess = () => {
                request.result.close();
                done(undefined);
            };
        });
        await expect(st.saveAnswer(answer)).rejects.toThrow(unusable);
        await new Promise((done) => {
            const request = indexedDB.deleteDatabase("bunpro-fsrs");
            request.onsuccess = () => done(undefined);
        });
        await st.saveAnswer(answer);
        expect(await st.loadAnswers()).toEqual([answer]);
    });

    it("lets a later version upgrade the database", async () => {
        await st.saveAnswer(answer);
        const upgraded = await new Promise<IDBDatabase>((done) => {
            const request = indexedDB.open("bunpro-fsrs", 2);
            request.onsuccess = () => done(request.result);
        });
        // Not blocked: this version's connection closed itself.
        expect(upgraded.version).toBe(2);
        upgraded.close();
    });

    it("says so where a write fails", async () => {
        // The same key added twice in one transaction: the second is refused, which aborts it.
        vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
            this: IDBObjectStore,
            value: unknown,
            key?: IDBValidKey,
        ) {
            this.add(value, key);
            return this.add(value, key);
        });
        await expect(st.saveAnswer(answer)).rejects.toThrow(unusable);
        vi.restoreAllMocks();
        expect(await st.loadAnswers()).toEqual([]);
    });
});

describe("what syncing remembers", () => {
    const remember = () => {
        st.lastSyncRunAt.save(1);
        st.lastFullSyncAt.save(2);
        st.syncFailure.save({ since: 3, last: 4, told: "lasting" });
        st.reportedProblems.save(["10:removed"]);
        st.ignoredWrapups.save([{ reviewId: 10, misses: 1 }]);
    };
    const remembered = () => [
        st.lastSyncRunAt.load(),
        st.lastFullSyncAt.load(),
        st.syncFailure.load(),
        st.reportedProblems.load(),
        st.ignoredWrapups.load(),
    ];

    it.each([
        [
            "a link is saved",
            () => {
                st.saveLink(LINK);
                return Promise.resolve();
            },
        ],
        ["the deck is unlinked", () => st.clearLink()],
    ])("is forgotten when %s, before panels hear of it", async (_, change) => {
        remember();
        let heard: unknown;
        const stop = st.onLinkChanged(() => (heard = remembered()));
        await change();
        stop();
        expect(heard).toEqual([0, 0, null, [], []]);
    });

    it("is kept when the account is added to the link", () => {
        remember();
        st.saveLink(LINK, { quiet: true });
        expect(remembered()).toEqual([
            1,
            2,
            { since: 3, last: 4, told: "lasting" },
            ["10:removed"],
            [{ reviewId: 10, misses: 1 }],
        ]);
    });
});

describe("the Log", () => {
    const entry = (id: number, kind = "warn") => ({
        id,
        at: id,
        kind,
        text: `t${id}`,
    });
    const range = (from: number, to: number) =>
        Array.from({ length: to - from + 1 }, (_, i) => entry(from + i));
    /** A new page: the modules afresh. */
    const otherTab = () => {
        vi.resetModules();
        return import("@/storage");
    };
    const newest = async (from = st) =>
        (await from.loadNotifications("", Infinity)).entries;
    const ids = async (from = st) => (await newest(from)).map((e) => e.id);
    /** The Log's database itself. */
    const logDb = () =>
        new Promise<IDBDatabase>((done) => {
            const request = indexedDB.open("bunpro-fsrs-log");
            request.onsuccess = () => done(request.result);
        });

    it("takes over the old list, once", async () => {
        const old = range(5, 204);
        world().gm.set("notifications", old);
        world().gm.set("notificationsReadTo", 200);

        expect(await newest()).toEqual([...old].reverse());
        expect(world().gm.has("notifications")).toBe(false);
        expect(await st.unreadCounts()).toEqual({ errors: 0, warnings: 4 });
        st.addNotification("error", "Next");
        expect((await ids())[0]).toBe(205);

        // An older script in another tab writes it again: not taken over.
        world().gm.set("notifications", [entry(900)]);
        expect((await ids(await otherTab()))[0]).toBe(205);
        expect(world().gm.has("notifications")).toBe(true);
    });

    it.each([
        ["the old list", range(1, 3), 3],
        ["an empty one (after a Clear)", [], 0],
        ["nothing stored", undefined, 0],
    ])(
        "counts the next entry as unread with the mark above %s",
        async (_, old, mark) => {
            if (old) world().gm.set("notifications", old);
            world().gm.set("notificationsReadTo", 50);

            expect(await st.unreadCounts()).toEqual({
                errors: 0,
                warnings: 0,
            });
            expect(world().gm.get("notificationsReadTo")).toBe(mark);
            st.addNotification("warn", "New");
            expect(await ids()).toContain(mark + 1);
            expect(await st.unreadCounts()).toEqual({
                errors: 0,
                warnings: 1,
            });
        },
    );

    it("skips what it can't read of the old list", async () => {
        world().gm.set("notifications", [
            entry(1),
            { id: 2, kind: "loud" },
            "junk",
            entry(3),
        ]);
        expect(await ids()).toEqual([3, 1]);
    });

    it("skips a stored entry it can't read, and leaves it", async () => {
        st.addNotification("warn", "Fine");
        await ids();
        const db = await logDb();
        db.transaction("entries", "readwrite")
            .objectStore("entries")
            .put({ id: 2, kind: "loud" });
        db.close();

        expect(await ids()).toEqual([1]);
        await st.removeRecover(2);
        await st.removeRecover(99);
        expect(await st.loadRecover(2)).toBeUndefined();
        expect(await ids()).toEqual([1]);
    });

    it("keeps the old list until the new database is written", async () => {
        world().gm.set("notifications", [entry(1)]);
        world().gm.set("notificationsReadTo", 1);
        // The same entry added twice: refused, which aborts the upgrade.
        vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
            this: IDBObjectStore,
            value: unknown,
        ) {
            this.add(value);
            return this.add(value);
        });
        await expect(newest()).rejects.toThrow();
        expect(world().gm.has("notifications")).toBe(true);
        vi.restoreAllMocks();
        expect(await ids()).toEqual([1]);
        expect(world().gm.has("notifications")).toBe(false);
    });

    it("keeps the newest 10,000", async () => {
        world().gm.set("notifications", range(1, 10_000));
        for (const text of ["a", "b", "c"]) st.addNotification("ok", text);
        // Each once, though read in batches.
        expect(await ids()).toEqual(
            Array.from({ length: 10_000 }, (_, i) => 10_003 - i),
        );

        const db = await logDb();
        const objects = db.transaction("entries").objectStore("entries");
        const count = objects.count();
        const first = objects.getKey(IDBKeyRange.lowerBound(0));
        await new Promise((done) => (objects.transaction.oncomplete = done));
        db.close();
        expect([count.result, first.result]).toEqual([10_000, 4]);
    });

    it("is shared by two tabs, each entry with its own id", async () => {
        const other = await otherTab();
        st.addNotification("warn", "Mine");
        other.addNotification("error", "Theirs");
        st.addNotification("ok", "Mine again");

        const seen = await newest(other);
        expect(seen.map((e) => e.id)).toEqual([3, 2, 1]);
        expect(await newest()).toEqual(seen);
    });

    it("tells every tab after each write", async () => {
        const changed = vi.fn();
        st.onNotificationsChanged(changed);
        st.addNotification("warn", "One");
        await ids();
        expect(changed).toHaveBeenCalledTimes(1);
        await st.removeRecover(1);
        expect(changed).toHaveBeenCalledTimes(2);
        await st.clearNotifications();
        expect(changed).toHaveBeenCalledTimes(3);
        expect(await ids()).toEqual([]);
    });

    it("is opened again after the browser closed it", async () => {
        const opening = vi.spyOn(indexedDB, "open");
        st.addNotification("warn", "Before");
        await ids();
        const request = opening.mock.results[0];
        if (request?.type !== "return") throw new Error("not opened");
        // As the browser does it: fake-indexeddb's forceCloseDatabase is
        // typed to take no connection.
        const db: IDBDatabase = request.value.result;
        db.close();
        db.onclose?.(new Event("close"));

        st.addNotification("warn", "After");
        expect(await ids()).toEqual([2, 1]);
    });

    it("warns once, and never fails the caller, without IndexedDB", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        withoutIndexedDb();

        expect(() => st.addNotification("warn", "One")).not.toThrow();
        st.addNotification("warn", "Two");
        await st.clearNotifications();
        await st.removeRecover(1);
        expect(await st.loadRecover(1)).toBeUndefined();
        await expect(newest()).rejects.toThrow();
        await expect(st.unreadCounts()).rejects.toThrow();
        expect(warn.mock.calls).toEqual([
            [
                expect.stringMatching(
                    /^\[bunpro-fsrs\] Can't keep the Log in this browser's storage \(IndexedDB\): /,
                ),
            ],
        ]);
    });
});
