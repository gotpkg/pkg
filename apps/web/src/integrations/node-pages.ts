import type { AstroIntegration } from "astro";

/**
 * The Node build's adapter. Rather than a server of its own, the build exports `handlePage` from
 * dist/node/server/entry.mjs for apps/server to mount after `/api` and `/dl` (README "Node").
 */
export function nodePages(): AstroIntegration {
    return {
        name: "@gotpkg/server-web/node-pages",
        hooks: {
            "astro:config:done": ({ setAdapter }) => {
                setAdapter({
                    name: "@gotpkg/server-web/node-pages",
                    entrypointResolution: "auto",
                    serverEntrypoint: new URL("../node/entry.ts", import.meta.url),
                    adapterFeatures: { buildOutput: "server" },
                    supportedAstroFeatures: { serverOutput: "stable", staticOutput: "stable" },
                });
            },
        },
    };
}
