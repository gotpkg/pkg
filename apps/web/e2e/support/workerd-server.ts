// The workerd store for the end-to-end suite, as Playwright's `webServer`: builds the Worker with
// the mail sink as its email sender (`--mode e2e`), migrates a fresh local D1 database, and serves
// the build with `vite preview`. Run with Node from apps/web/.
//
// The build runs without the store's secrets in its environment: the Cloudflare plugin would
// copy them into dist/e2e/server/.dev.vars, and `vite preview` would then read only that file
// instead of the environment that also holds STORE_ORIGIN.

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
    Object.entries(process.env).filter(([name]) => !name.startsWith("STORE_")),
);
run("node_modules/.bin/vite", ["build", "--mode", "e2e"], buildEnvironment);
run(
    "node_modules/.bin/wrangler",
    ["d1", "migrations", "apply", "pkg-store", "--local", "--persist-to", state],
    process.env,
);
const preview = spawn(
    "node_modules/.bin/vite",
    ["preview", "--mode", "e2e", "--host", "localhost", "--port", port, "--strictPort"],
    { stdio: "inherit", env: { ...process.env, E2E_STATE: state } },
);
for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => preview.kill(signal));
}
preview.on("exit", code => process.exit(code ?? 0));
