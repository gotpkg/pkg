import { createServer } from "node:net";

import { defineConfig, devices } from "@playwright/test";

import { adminStatePath, type Harness, mailboxUrl, SERVER_SETTINGS } from "./e2e/support/servers";

// End-to-end tests against the built app on both runtimes, each its own server with its own mailbox
// in the suite's mail sink (e2e/global-setup.ts): workerd (`vite preview` of the e2e Worker build
// with local D1 and R2) and Node (apps/server's harness with SQLite and a directory, serving the
// Node build). `mise run server:e2e` builds the Node pages first; the workerd build is part of its
// server's start.

async function freePort(): Promise<number> {
    const { promise, resolve, reject } = Promise.withResolvers<number>();
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        server.close(() =>
            typeof address === "object" && address !== null
                ? resolve(address.port)
                : reject(new Error("no port")),
        );
    });
    return await promise;
}

// The runner re-reads this file in every worker process; they inherit the ports the first process
// picked, so each checkout and run gets its own, never the website's 4327 and 4328.
process.env.E2E_WORKERD_PORT ??= String(await freePort());
process.env.E2E_NODE_PORT ??= String(await freePort());
process.env.E2E_MAIL_SINK_PORT ??= String(await freePort());

// Passkeys need a host name, so the servers' origins use localhost.
const origins: Record<Harness, string> = {
    workerd: `http://localhost:${process.env.E2E_WORKERD_PORT}`,
    node: `http://localhost:${process.env.E2E_NODE_PORT}`,
};

function harnessProjects(harness: Harness) {
    const use = { ...devices["Desktop Chrome"], baseURL: origins[harness] };
    return [
        {
            name: `${harness}-bootstrap`,
            testMatch: /bootstrap\.setup\.ts/,
            metadata: { harness },
            use,
        },
        {
            name: harness,
            testMatch: /\.spec\.ts/,
            dependencies: [`${harness}-bootstrap`],
            metadata: { harness, adminState: adminStatePath(harness) },
            use,
        },
    ];
}

export default defineConfig({
    testDir: "e2e",
    globalSetup: "./e2e/global-setup.ts",
    // Tests in a file share their server's state and run in order; both servers run side by side.
    fullyParallel: false,
    workers: 2,
    forbidOnly: Boolean(process.env.CI),
    retries: 0,
    timeout: 60_000,
    reporter: process.env.CI ? "github" : "list",
    use: { trace: "retain-on-failure" },
    projects: [...harnessProjects("workerd"), ...harnessProjects("node")],
    webServer: [
        {
            command: "node e2e/support/workerd-server.ts",
            url: `${origins.workerd}/api/health`,
            reuseExistingServer: false,
            timeout: 180_000,
            env: {
                ...SERVER_SETTINGS,
                PKG_SERVER_ORIGIN: origins.workerd,
                VITE_E2E_MAIL_SINK: mailboxUrl("workerd"),
            },
        },
        {
            command: "node e2e/support/node-server.ts",
            url: `${origins.node}/api/health`,
            reuseExistingServer: false,
            timeout: 60_000,
            env: {
                ...SERVER_SETTINGS,
                PKG_SERVER_ORIGIN: origins.node,
                E2E_NODE_PORT: process.env.E2E_NODE_PORT,
                // Each test presents its own client address (e2e/support/fixtures.ts).
                PKG_SERVER_TRUSTED_PROXIES: "127.0.0.1",
                E2E_NODE_MAILBOX: mailboxUrl("node"),
            },
        },
    ],
});
