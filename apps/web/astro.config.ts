import { fileURLToPath } from "node:url";

import cloudflare from "@astrojs/cloudflare";
import react from "@astrojs/react";
import tailwindcss from "@tailwindcss/vite";
import { redact } from "@tanstack/redact/vite";
import { defineConfig, passthroughImageService } from "astro/config";

import { nodePages } from "./src/integrations/node-pages";

// Mise owns the task graph (`mise tasks`); this file configures Astro only. One source, four
// builds, chosen by `PKG_SERVER_WEB_BUILD`:
//
// - `workers` (the default): the Worker, through the Cloudflare adapter, into dist/.
// - `node`: the same pages as the handler apps/server mounts, into dist/node/.
// - `e2e`: the Worker with its email sender (`#email-sender`) and APNs delivery
//   (`#notification-delivery`) swapped for the end-to-end suite's mail sink and scripted delivery,
//   into dist/e2e/ so it never overwrites the production build.
// - `dev`: `astro dev`, with an email sender that prints each message in the terminal.
const BUILDS = ["workers", "node", "e2e", "dev"] as const;
type Build = (typeof BUILDS)[number];

const build = (process.env.PKG_SERVER_WEB_BUILD ?? "workers") as Build;
if (!BUILDS.includes(build)) {
    throw new Error(`PKG_SERVER_WEB_BUILD must be one of ${BUILDS.join(", ")}, not ${build}.`);
}

const replacements: Partial<Record<Build, Record<string, string>>> = {
    e2e: {
        "#email-sender": "./e2e/support/workers-email-sender.ts",
        "#notification-delivery": "./e2e/support/workers-notification-delivery.ts",
    },
    dev: { "#email-sender": "./src/workers/console-email-sender.ts" },
};

const outDirs: Record<Build, string> = {
    workers: "./dist",
    node: "./dist/node",
    e2e: "./dist/e2e",
    dev: "./dist",
};

export default defineConfig({
    output: "server",
    outDir: outDirs[build],
    // Built bundles keep the `/assets/` prefix the Node server serves as immutable.
    build: { assets: "assets" },
    // Astro 7's default, `'jsx'`, also collapses whitespace between inline elements (`</a> <a>`
    // loses its space). `true` keeps the pre-7 rendering of prose and inline markup, as site/ does.
    compressHTML: true,
    // Pages show the API's images as they are; nothing is transformed at build or request time.
    image: { service: passthroughImageService() },
    // The API's session cookie authenticates; Astro's own sessions are unused.
    session: false,
    // A form posted from another origin is refused (README "Before sign-in").
    security: { checkOrigin: true },
    adapter:
        build === "node"
            ? nodePages()
            : cloudflare({
                  imageService: "passthrough",
                  // The end-to-end suite gives each run its own local D1 and R2.
                  persistState: process.env.E2E_STATE ? { path: process.env.E2E_STATE } : true,
              }),
    integrations: [react()],
    vite: {
        plugins: [
            // Redact stands in for React and React DOM in the islands and in server rendering.
            // `nano` turns every optional feature off. React Aria needs context, `forwardRef` for
            // the refs its controls work through, and portals for its overlays; islands hydrate,
            // and @astrojs/react's static-HTML wrapper needs `memo`.
            redact({
                preset: "nano",
                features: {
                    hydration: true,
                    memo: true,
                    context: true,
                    forwardRef: true,
                    portal: true,
                },
            }),
            tailwindcss(),
        ],
        resolve: {
            alias: Object.fromEntries(
                Object.entries(replacements[build] ?? {}).map(([module, path]) => [
                    module,
                    fileURLToPath(new URL(path, import.meta.url)),
                ]),
            ),
        },
        // The Node server's image carries no node_modules: the page handler bundles every package
        // and imports only Node's built-in modules.
        ...(build === "node" ? { ssr: { noExternal: true, target: "node" as const } } : {}),
    },
    devToolbar: { enabled: false },
});
