/** The script's messages: to the console, and to Settings → Log. */
import { addNotification, type LogEntry, type LogExtra } from "@/storage";

/**
 * Nothing is shown on the page. Each call adds one, even if it reads like the
 * last: callers tell a problem that persists only once.
 */
export function notify(
    kind: LogEntry["kind"],
    text: string,
    extra?: LogExtra,
): void {
    console.info(`[bunpro-fsrs] ${text}`);
    addNotification(kind, text, extra);
}
