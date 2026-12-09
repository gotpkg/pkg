import { defineConfig } from "vitest/config";

// Unit tests only: no Worker and no browser. The end-to-end suite (playwright.config.ts) runs the
// built site in workerd and in the Node server.
export default defineConfig({
    test: {
        projects: [
            {
                test: {
                    name: "site",
                    include: ["src/**/*.test.ts"],
                    environment: "happy-dom",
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
