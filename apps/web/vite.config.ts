import { fileURLToPath } from "node:url";

import { cloudflare } from "@cloudflare/vite-plugin";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import { devtools } from "@tanstack/devtools-vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig, type PluginOption } from "vite";
import devtoolsJson from "vite-plugin-devtools-json";

// Mise owns the task graph (`mise tasks`); this file configures Vite only. One source, three
// builds, chosen by `--mode`:
//
// - production (`vite build`): the Worker, rendered in workerd through the Cloudflare plugin.
// - `node`: the same pages without the Cloudflare plugin, as the page handler apps/server mounts.
// - `e2e`: the Worker with its email sender (`#email-sender`) and APNs delivery
//   (`#notification-delivery`) swapped for the end-to-end suite's mail sink and scripted
//   delivery, in dist/e2e/ so it never overwrites the production build.
//
// `vite dev` swaps the email sender for one that prints messages to the terminal.
const replacements: Record<string, Record<string, string>> = {
    e2e: {
        "#email-sender": "./e2e/support/workers-email-sender.ts",
        "#notification-delivery": "./e2e/support/workers-notification-delivery.ts",
    },
    development: { "#email-sender": "./src/workers/console-email-sender.ts" },
};

export default defineConfig(({ mode }) => {
    const node = mode === "node";
    const plugins: PluginOption[] = [
        // TanStack devtools; removed from production builds.
        devtools(),
        // Lets Chrome DevTools map the dev server to this checkout. Dev server only.
        devtoolsJson(),
        tailwindcss(),
        node
            ? []
            : cloudflare({
                  viteEnvironment: { name: "ssr" },
                  // The end-to-end suite gives each run its own local D1 and R2.
                  persistState: process.env.E2E_STATE ? { path: process.env.E2E_STATE } : true,
              }),
        tanstackStart(node ? { server: { entry: "node/server.ts" } } : {}),
        react(),
        babel({ presets: [reactCompilerPreset()] }),
    ];
    return {
        build: { outDir: node ? "dist/node" : mode === "e2e" ? "dist/e2e" : "dist" },
        // The Node server's image carries no node_modules: the page handler bundles every package
        // and imports only Node's built-in modules.
        ...(node ? { ssr: { noExternal: true, target: "node" as const } } : {}),
        resolve: {
            alias: Object.fromEntries(
                Object.entries(replacements[mode] ?? {}).map(([module, path]) => [
                    module,
                    fileURLToPath(new URL(path, import.meta.url)),
                ]),
            ),
        },
        plugins,
    };
});
