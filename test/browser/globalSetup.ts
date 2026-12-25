/**
 * Builds the userscript once, as `pnpm build` does, into a temporary directory:
 * not dist/, which may be being served.
 */
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import type { TestProject } from "vitest/node";

declare module "vitest" {
    interface ProvidedContext {
        /** The built userscript's path. */
        userscript: string;
    }
}

export default async function setup(project: TestProject) {
    const outDir = await mkdtemp(join(tmpdir(), "bunpro-fsrs-build-"));
    const remove = () => rm(outDir, { recursive: true, force: true });
    const root = resolve(import.meta.dirname, "../..");
    try {
        // A process of its own: Vitest's NODE_ENV=test would make a
        // development build.
        await promisify(execFile)(
            process.execPath,
            [
                join(root, "node_modules/vite/bin/vite.js"),
                "build",
                "--outDir",
                outDir,
                "--emptyOutDir",
            ],
            { cwd: root, env: { ...process.env, NODE_ENV: "production" } },
        );
    } catch (error) {
        await remove();
        throw error;
    }
    project.provide("userscript", join(outDir, "bunpro-fsrs.user.js"));
    return remove;
}
