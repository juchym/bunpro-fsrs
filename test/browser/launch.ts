/**
 * Starts a new headless browser with an empty, temporary profile and home, so
 * that nothing of the user's own browsers or files is read or written. Its
 * proxy is a port nothing listens on: a request that isn't answered by
 * interception can't leave.
 */
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import puppeteer, { type Browser } from "puppeteer-core";

const BROWSERS = {
    zen: { kind: "firefox", path: "/opt/zen-browser-bin/zen-bin" },
    helium: { kind: "chrome", path: "/opt/helium-browser-bin/helium" },
} as const;

/** Binding a port this low needs root, so nothing answers. */
const DEAD_PORT = 1;

/** `BROWSER` is zen (default), helium, or with `BROWSER_PATH` firefox or chrome. */
function chosen(): { kind: "firefox" | "chrome"; path: string } {
    const name = process.env["BROWSER"] ?? "zen";
    const path = process.env["BROWSER_PATH"];
    const known =
        name === "zen" || name === "helium" ? BROWSERS[name] : undefined;
    const kind =
        known?.kind ??
        (name === "firefox" || name === "chrome" ? name : undefined);
    const executable = path ?? known?.path;
    if (!kind || !executable)
        throw new Error(
            "BROWSER must be zen or helium, or firefox or chrome with BROWSER_PATH.",
        );
    if (!existsSync(executable))
        throw new Error(
            `No browser at ${executable}: set BROWSER and BROWSER_PATH.`,
        );
    return { kind, path: executable };
}

const firefoxPrefs = (downloads: string) => ({
    "network.proxy.type": 1,
    "network.proxy.http": "127.0.0.1",
    "network.proxy.http_port": DEAD_PORT,
    "network.proxy.ssl": "127.0.0.1",
    "network.proxy.ssl_port": DEAD_PORT,
    "network.proxy.no_proxies_on": "",
    "network.proxy.allow_hijacking_localhost": true,
    // Or a dead proxy is skipped and the request goes out directly.
    "network.proxy.failover_direct": false,
    "network.proxy.allow_bypass": false,
    "network.trr.mode": 5,
    "network.dns.disablePrefetch": true,
    "network.prefetch-next": false,
    "network.captive-portal-service.enabled": false,
    "network.connectivity-service.enabled": false,
    "browser.download.folderList": 2,
    "browser.download.dir": downloads,
    "browser.download.useDownloadDir": true,
});

export interface Launched {
    browser: Browser;
    /** Where the browser saves downloads. */
    downloads: string;
    /** Closes the browser and deletes its profile and files. */
    close: () => Promise<void>;
}

export async function launch(): Promise<Launched> {
    const { kind, path } = chosen();
    const dir = await mkdtemp(join(tmpdir(), "bunpro-fsrs-browser-"));
    const remove = () =>
        rm(dir, { recursive: true, force: true, maxRetries: 5 });
    const home = join(dir, "home");
    const downloads = join(dir, "downloads");
    try {
        await mkdir(home);
        await mkdir(downloads);
        const browser = await puppeteer.launch({
            browser: kind,
            executablePath: path,
            headless: true,
            userDataDir: join(dir, "profile"),
            env: {
                ...process.env,
                HOME: home,
                XDG_CONFIG_HOME: join(home, ".config"),
                XDG_CACHE_HOME: join(home, ".cache"),
                XDG_DATA_HOME: join(home, ".local/share"),
                XDG_DOWNLOAD_DIR: downloads,
                // Nothing of the desktop session, where the user's browsers are.
                DISPLAY: undefined,
                WAYLAND_DISPLAY: undefined,
                DBUS_SESSION_BUS_ADDRESS: "disabled:",
            },
            ...(kind === "firefox"
                ? {
                      args: ["--no-remote"],
                      extraPrefsFirefox: firefoxPrefs(downloads),
                  }
                : {
                      args: [
                          `--proxy-server=127.0.0.1:${DEAD_PORT}`,
                          // Chromium bypasses a proxy for localhost by default.
                          "--proxy-bypass-list=<-loopback>",
                      ],
                  }),
        });
        return {
            browser,
            downloads,
            close: async () => {
                try {
                    await browser.close();
                } finally {
                    await remove();
                }
            },
        };
    } catch (error) {
        await remove();
        throw error;
    }
}
