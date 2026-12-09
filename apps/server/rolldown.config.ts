import { existsSync } from "node:fs";
import { cp } from "node:fs/promises";

import { defineConfig, type Plugin, type RolldownOptions } from "rolldown";

// Self-contained Node programs with every dependency bundled, so the images need no node_modules.
// `build` writes both; `build:apns-sender` only the APNs Container's, which needs neither the API
// nor the web app.
const migrations = new URL("../../services/api/drizzle", import.meta.url);
const webBuild = new URL("../web/dist/node", import.meta.url);

const serverAssets: Plugin = {
    name: "server-assets",
    async writeBundle() {
        await cp(migrations, "dist/server/drizzle", { recursive: true });
        if (existsSync(webBuild)) await cp(webBuild, "dist/server/web", { recursive: true });
        else console.warn("apps/web/dist/node is missing: this build serves /api and /dl only.");
    },
};

/** dist/server/: the server and the recovery command, beside the migrations and the web app. */
const server: RolldownOptions = {
    input: { main: "src/main.ts", recover: "src/recover.ts" },
    platform: "node",
    output: { dir: "dist/server", format: "esm", cleanDir: true },
    plugins: [serverAssets],
};

/** dist/apns-sender/: the Workers deployment's private APNs sender. */
const apnsSender: RolldownOptions = {
    input: { "apns-sender": "src/apns/container.ts" },
    platform: "node",
    output: { dir: "dist/apns-sender", format: "esm", cleanDir: true },
};

export default defineConfig(
    process.env.PKG_SERVER_BUILD === "apns-sender" ? [apnsSender] : [server, apnsSender],
);
