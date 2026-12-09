import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// The API's tests run in workerd, the runtime the server ships in on Workers, against local D1 and
// R2 bindings (wrangler.jsonc). Each test file gets its own D1 database, which
// src/testing/setup.ts migrates with the SQL files Wrangler applies in production. The tools run
// on Node, as mise runs them.
export default defineConfig(async () => {
    const migrations = await readD1Migrations({
        migrationsDir: "drizzle",
        migrationsPattern: "drizzle/*/migration.sql",
    });
    return {
        test: {
            projects: [
                {
                    plugins: [
                        cloudflareTest({
                            wrangler: { configPath: "./wrangler.jsonc" },
                            miniflare: { bindings: { TEST_MIGRATIONS: migrations } },
                        }),
                    ],
                    test: {
                        name: "workers",
                        include: ["src/**/*.test.ts"],
                        setupFiles: ["src/testing/setup.ts"],
                        testTimeout: 60_000,
                        hookTimeout: 60_000,
                    },
                },
                {
                    test: {
                        name: "tools",
                        include: ["tools/**/*.test.ts"],
                        environment: "node",
                    },
                },
            ],
        },
    };
});
