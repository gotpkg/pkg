import { defineConfig } from "vitest/config";

// Unit tests only: no Worker and no browser. The end-to-end suite (playwright.config.ts) runs the
// built app in workerd and in the Node server.
export default defineConfig({
    test: {
        projects: [
            {
                test: {
                    name: "app",
                    include: ["src/**/*.test.{ts,tsx}"],
                    environment: "happy-dom",
                    setupFiles: ["src/testing/setup.ts"],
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
});
