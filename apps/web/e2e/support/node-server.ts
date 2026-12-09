// The Node server for the end-to-end suite, as Playwright's `webServer`: apps/server's harness
// (`startPkgServer`) on a fresh SQLite database and artifact directory, serving the Node build's
// pages (dist/node/server/entry.mjs), sending email to the suite's mail sink and notifications to
// its scripted APNs. Run with Node from apps/web/ after `mise run server:build:node`.
//
// apps/server and the API are TypeScript sources written for a bundler, so Vite's module loader
// runs them here, as the server's own build would bundle them.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { createServer } from "vite";

const { E2E_NODE_PORT: port, E2E_NODE_MAILBOX: mailbox } = process.env;
if (port === undefined || mailbox === undefined) {
    throw new Error("Set E2E_NODE_PORT and E2E_NODE_MAILBOX");
}

const loader = await createServer({
    configFile: false,
    appType: "custom",
    logLevel: "error",
    server: { middlewareMode: true, hmr: false, ws: false },
});
const { startPkgServer } = await loader.ssrLoadModule("@gotpkg/server-node");
const { sinkEmailSender } = await loader.ssrLoadModule("/e2e/support/sink-email-sender.ts");
const { scriptedNotificationDelivery } = await loader.ssrLoadModule(
    "/e2e/support/scripted-notification-delivery.ts",
);
const { handlePage } = await import(pathToFileURL("dist/node/server/entry.mjs").href);

const dataDir = mkdtempSync(join(tmpdir(), "pkg-server-e2e-"));
const server = await startPkgServer({
    env: {
        ...process.env,
        PKG_SERVER_STORAGE: "filesystem",
        PKG_SERVER_DATA_DIR: dataDir,
        PORT: port,
    },
    hostname: "127.0.0.1",
    migrations: "../../services/api/drizzle",
    pages: handlePage,
    email: sinkEmailSender(mailbox),
    notifications: scriptedNotificationDelivery(),
});
console.log(`Node server listening at ${server.url}`);

async function stop() {
    await server.stop();
    await loader.close();
    rmSync(dataDir, { recursive: true, force: true });
    process.exit(0);
}
process.on("SIGINT", () => void stop());
process.on("SIGTERM", () => void stop());
