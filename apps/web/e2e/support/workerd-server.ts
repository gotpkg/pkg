// The workerd server for the end-to-end suite, as Playwright's `webServer`: builds the Worker with
// the mail sink as its email sender (`PKG_SERVER_WEB_BUILD=e2e`), migrates a fresh local D1
// database, and serves the build with `astro preview`. Run with Node from apps/web/.
//
// The build runs without the server's secrets in its environment: the Cloudflare plugin would
// copy them into dist/e2e/server/.dev.vars, and `astro preview` would then read only that file
// instead of the environment that also holds PKG_SERVER_ORIGIN.

import { spawn, spawnSync } from "node:child_process";
import { rmSync } from "node:fs";

const state = ".wrangler/e2e";
const port = process.env.E2E_WORKERD_PORT;
if (port === undefined) {
    throw new Error("Set E2E_WORKERD_PORT");
}

function run(command: string, args: string[], env: NodeJS.ProcessEnv): void {
    const result = spawnSync(command, args, { stdio: "inherit", env });
    if (result.status !== 0) {
        process.exit(result.status ?? 1);
    }
}

rmSync(state, { recursive: true, force: true });
const buildEnvironment = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith("PKG_SERVER_")),
);
run("node_modules/.bin/astro", ["build"], { ...buildEnvironment, PKG_SERVER_WEB_BUILD: "e2e" });
run(
    "node_modules/.bin/wrangler",
    ["d1", "migrations", "apply", "pkg-server", "--local", "--persist-to", state],
    process.env,
);
// `--ignore-lock` keeps the server in the foreground, where Playwright manages it, even when Astro
// detects a coding agent and would otherwise start it in the background.
const preview = spawn(
    "node_modules/.bin/astro",
    ["preview", "--host", "localhost", "--port", port, "--ignore-lock"],
    { stdio: "inherit", env: { ...process.env, PKG_SERVER_WEB_BUILD: "e2e", E2E_STATE: state } },
);
for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => preview.kill(signal));
}
preview.on("exit", code => process.exit(code ?? 0));
