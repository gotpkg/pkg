import { defineConfig } from "vitest/config";

// The core is portable, but its tests run on Node: test/ builds an in-memory SQLite database
// from the Drizzle schema with node:sqlite and drizzle-kit.
export default defineConfig({
    test: {
        include: ["src/**/*.test.ts", "test/**/*.test.ts"],
        environment: "node",
    },
});
