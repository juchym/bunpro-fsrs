/**
 * Starts a throwaway Anki with AnkiConnect for `pnpm test:anki` and stops it
 * (and deletes its folder) afterwards. Needs a system Anki that `python3` can
 * `import aqt` from (`ANKI_BIN`, `ANKI_PYTHON`), Linux, and a cached or
 * downloadable AnkiConnect.
 */
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
    mkdir,
    mkdtemp,
    readFile,
    rm,
    unlink,
    writeFile,
} from "node:fs/promises";
import { createConnection } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import type { TestProject } from "vitest/node";

declare module "vitest" {
    interface ProvidedContext {
        /** The throwaway Anki's AnkiConnect, e.g. http://127.0.0.1:8766. */
        ankiUrl: string;
    }
}

/** The AnkiConnect release the tests run against: the latest release. */
const ANKI_CONNECT_TAG = "26.12.25.0";
const ANKI_CONNECT_SHA256 =
    "18d0ab19466c4425b2e327130865f894f5bcf7bed505f45ebf8526e84fce6540";
/** AnkiConnect's add-on ID: the folder name it's installed under. */
const ADDON_ID = "2055492159";
const STARTUP_MS = 60_000;
const STOP_MS = 5_000;

const run = promisify(execFile);
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

const sha256 = (data: Uint8Array) =>
    createHash("sha256").update(data).digest("hex");

/** The AnkiConnect tarball, from the cache or else downloaded and cached. */
async function tarball(): Promise<string> {
    const cache = process.env["XDG_CACHE_HOME"] ?? join(homedir(), ".cache");
    const file = join(
        cache,
        "bunpro-fsrs",
        `anki-connect-${ANKI_CONNECT_TAG}.tar.gz`,
    );
    if (!existsSync(file)) {
        const url = `https://github.com/FooSoft/anki-connect/archive/refs/tags/${ANKI_CONNECT_TAG}.tar.gz`;
        const res = await fetch(url);
        if (!res.ok) throw new Error(`Downloading ${url}: HTTP ${res.status}`);
        await mkdir(join(cache, "bunpro-fsrs"), { recursive: true });
        await writeFile(file, new Uint8Array(await res.arrayBuffer()));
    }
    if (sha256(await readFile(file)) !== ANKI_CONNECT_SHA256) {
        await unlink(file);
        throw new Error(
            `${file} is not AnkiConnect ${ANKI_CONNECT_TAG} (wrong sha256); deleted it. Run again to download it afresh.`,
        );
    }
    return file;
}

/** Seeds the base folder, so Anki starts without its language dialog. */
async function seed(base: string): Promise<void> {
    const python = process.env["ANKI_PYTHON"] ?? "python3";
    try {
        await run(python, [resolve(import.meta.dirname, "seed.py"), base], {
            env: { ...process.env, QT_QPA_PLATFORM: "offscreen" },
        });
    } catch (error) {
        throw new Error(
            `Couldn't seed Anki's folder with ${python}. Anki must be installed so that this interpreter can "import aqt"; or set ANKI_PYTHON. ${String(error)}`,
            { cause: error },
        );
    }
}

/** Installs AnkiConnect in the base folder, listening on `port`. */
async function installAnkiConnect(
    base: string,
    file: string,
    port: number,
): Promise<void> {
    const dir = join(base, "addons21", ADDON_ID);
    await mkdir(dir, { recursive: true });
    // Only the add-on itself: the folder `plugin/` of the repository.
    await run("tar", [
        "-xzf",
        file,
        "-C",
        dir,
        "--strip-components=2",
        `anki-connect-${ANKI_CONNECT_TAG}/plugin`,
    ]);
    const config = join(dir, "config.json");
    const settings = JSON.parse(await readFile(config, "utf8")) as object;
    await writeFile(
        config,
        JSON.stringify(
            // AnkiConnect looks for requests on a timer, every 25 ms by
            // default: too slow for a run that makes thousands.
            { ...settings, webBindPort: port, apiPollInterval: 1 },
            null,
            2,
        ),
    );
}

/** Whether something listens on the port; connects and says nothing. */
function portInUse(port: number): Promise<boolean> {
    return new Promise((done) => {
        const socket = createConnection({ port, host: "127.0.0.1" });
        socket.once("connect", () => {
            socket.destroy();
            done(true);
        });
        socket.once("error", () => {
            done(false);
        });
    });
}

async function answers(url: string): Promise<boolean> {
    try {
        const res = await fetch(url, {
            method: "POST",
            body: JSON.stringify({ action: "version", version: 6 }),
            signal: AbortSignal.timeout(1000),
        });
        return res.ok;
    } catch {
        return false;
    }
}

interface Anki {
    child: ChildProcess;
    /** The end of what Anki printed, for error messages. */
    output: () => string;
    exited: () => boolean;
}

function start(base: string): Anki {
    const bin = process.env["ANKI_BIN"] ?? "anki";
    let text = "";
    let exited = false;
    const child = spawn(bin, ["-b", base, "-p", "Test"], {
        env: {
            ...process.env,
            // Anki is single-instance per user; without its own key a second
            // one just talks to the user's running Anki and exits.
            ANKI_SINGLE_INSTANCE_KEY: "bunpro-fsrs-test",
            QT_QPA_PLATFORM: "offscreen",
            // Offscreen, Anki crashes within seconds (SIGTRAP in
            // libQt6WebEngineCore) unless the GPU is off.
            QTWEBENGINE_CHROMIUM_FLAGS: "--disable-gpu",
        },
        stdio: ["ignore", "pipe", "pipe"],
    });
    const keep = (chunk: Buffer) => {
        text = (text + chunk.toString()).slice(-2000);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    child.on("error", (error) => {
        text += `${error.message}\n`;
        exited = true;
    });
    child.on("exit", () => {
        exited = true;
    });
    return { child, output: () => text, exited: () => exited };
}

async function stop(anki: Anki): Promise<void> {
    if (anki.exited()) return;
    const gone = new Promise((done) => anki.child.once("exit", done));
    anki.child.kill("SIGTERM");
    const timer = setTimeout(() => anki.child.kill("SIGKILL"), STOP_MS);
    await gone;
    clearTimeout(timer);
}

async function waitForAnki(anki: Anki, url: string): Promise<void> {
    const until = Date.now() + STARTUP_MS;
    while (Date.now() < until) {
        if (anki.exited()) break;
        if (await answers(url)) return;
        await sleep(500);
    }
    const why = anki.exited()
        ? "exited early"
        : `didn't answer in ${STARTUP_MS / 1000} s`;
    throw new Error(
        `Anki ${why}. Is ANKI_BIN right (${process.env["ANKI_BIN"] ?? "anki"})? Its output ended:\n${anki.output()}`,
    );
}

export default async function setup(project: TestProject) {
    const port = Number(process.env["ANKI_TEST_PORT"] ?? 8766);
    const url = `http://127.0.0.1:${port}`;
    const file = await tarball();
    if (await portInUse(port))
        throw new Error(
            `Port ${port} is in use; stop what listens there or set ANKI_TEST_PORT.`,
        );
    const base = await mkdtemp(join(tmpdir(), "bunpro-fsrs-anki-"));
    let anki: Anki | undefined;
    const cleanup = async () => {
        if (anki) await stop(anki);
        await rm(base, { recursive: true, force: true });
    };
    try {
        await seed(base);
        await installAnkiConnect(base, file, port);
        anki = start(base);
        await waitForAnki(anki, url);
    } catch (error) {
        await cleanup();
        throw error;
    }
    project.provide("ankiUrl", url);
    return cleanup;
}
