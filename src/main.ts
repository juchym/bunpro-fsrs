import { GM, GM_registerMenuCommand } from "$";

import { forwardAnswer } from "./bridge/forward";
import { syncDue, watchSyncDue } from "./bridge/syncDue";
import { rememberLessons } from "./bridge/autoBridge";
import { watchAnswers, watchLessons } from "./bunpro/answers";
import { watchLessonMisses } from "./bunpro/lessonMisses";
import { watchItemPages } from "./ui/bridgeMount";
import { adoptLegacyAnswers } from "./storage";
import { openSettings } from "./ui/dialog";

function start() {
    adoptLegacyAnswers();
    watchLessons(rememberLessons);
    watchLessonMisses();
    watchAnswers(forwardAnswer);
    GM_registerMenuCommand("Settings", openSettings);
    GM_registerMenuCommand(
        "Sync with Anki now",
        () => void syncDue({ manual: true }),
    );
    watchItemPages();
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
