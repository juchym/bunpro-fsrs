import { GM, GM_registerMenuCommand } from "$";

import { enqueue, forwardAnswer } from "./bridge/forward";
import { endInflight, markInflight } from "./bridge/inflight";
import {
    syncAfterAction,
    syncDue,
    syncsSettled,
    watchSyncDue,
} from "./bridge/syncDue";
import { queueWrapupMisses } from "./bridge/wrapupMisses";
import { rememberLessons } from "./bridge/autoBridge";
import {
    watchAnswers,
    watchLessons,
    watchPageReads,
    watchDueReads,
    watchPendingReviews,
    watchReviewActions,
    watchSessionStart,
} from "./bunpro/answers";
import { watchLessonMisses } from "./bunpro/lessonMisses";
import { loadExperiments, queueChanged } from "./storage";
import { openSettings } from "./ui/dialog";
import { mountIndicator } from "./ui/indicatorMount";

function start() {
    watchLessons(rememberLessons);
    watchLessonMisses();
    watchAnswers({
        start: markInflight,
        answer: forwardAnswer,
        failed: endInflight,
    });
    watchReviewActions((reviewIds) => void syncAfterAction(reviewIds));
    // A read changes nothing, so the queue isn't marked as changed.
    watchPageReads((reviewIds) => void syncAfterAction(reviewIds));
    watchPendingReviews((reviews) => {
        const seen = Date.now();
        // Read now, not at start: another tab may have changed it.
        if (!loadExperiments().wrapups) return;
        enqueue(() => queueWrapupMisses(reviews, seen));
    });
    watchSessionStart(async () => {
        // Read the queue afresh, not the kept copy.
        queueChanged();
        await syncDue({ beforeSession: true });
    });
    // One macrotask first: the listeners of the event that made the page read
    // (a focus, a load) must have started their sync.
    watchDueReads(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
        await syncsSettled();
    });
    // Not passed as is: Tampermonkey gives a command's callback an event.
    GM_registerMenuCommand("Settings", () => openSettings());
    GM_registerMenuCommand(
        "Sync with Anki now",
        () => void syncDue({ manual: true }),
    );
    mountIndicator();
    // After the page's own start-up requests. Each sync first sends answers
    // still waiting from earlier pages.
    const later = () => setTimeout(() => watchSyncDue(), 1500);
    if (document.readyState === "loading")
        document.addEventListener("DOMContentLoaded", later, { once: true });
    else later();
}

// In dev mode the loader passes the GM functions under a key hashed from the
// userscript header; after a header change the installed loader is stale.
if (import.meta.env.DEV && typeof GM === "undefined") {
    console.error(
        "[bunpro-fsrs] GM functions missing: the userscript header changed. Restart pnpm dev, reinstall the dev script from http://127.0.0.1:5173/__vite-plugin-monkey.install.user.js and reload.",
    );
} else {
    start();
}
