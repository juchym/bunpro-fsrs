import { GM_registerMenuCommand, GM_xmlhttpRequest } from "$";

import { forwardAnswer, retryPending } from "./bridge/forward";
import { makeDue, watchMakeDue } from "./bridge/makeDue";
import { rememberLessons } from "./bridge/autoBridge";
import { watchAnswers, watchLessons } from "./bunpro/answers";
import { watchLessonMisses } from "./bunpro/lessonMisses";
import { watchItemPages } from "./ui/bridgeMount";
import { openSettings } from "./ui/dialog";

function start() {
    watchLessons(rememberLessons);
    watchLessonMisses();
    watchAnswers(forwardAnswer);
    GM_registerMenuCommand("Settings", openSettings);
    GM_registerMenuCommand(
        "Check due items now",
        () => void makeDue({ manual: true }),
    );
    watchItemPages();
    retryPending();
    // After the page's own start-up requests.
    const later = () => setTimeout(() => watchMakeDue(), 1500);
    if (document.readyState === "loading")
        document.addEventListener("DOMContentLoaded", later, { once: true });
    else later();
}

// In dev mode the loader passes the GM functions under a key hashed from the
// userscript header; after a header change the installed loader is stale.
if (import.meta.env.DEV && typeof GM_xmlhttpRequest !== "function") {
    console.error(
        "[bunpro-fsrs] GM functions missing: the userscript header changed. Restart pnpm dev, reinstall the dev script from http://127.0.0.1:5173/__vite-plugin-monkey.install.user.js and reload.",
    );
} else {
    start();
}
