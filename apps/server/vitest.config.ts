import { defineConfig } from "vitest/config";

// --expose-gc lets the streaming tests measure the memory an adapter holds rather than only the
// length it returns. The s3 project runs against an S3-compatible server in Docker
// (src/testing/s3-server.ts).
export default defineConfig({
    test: {
        execArgv: ["--expose-gc"],
        projects: [
            {
                extends: true,
                test: {
                    name: "node",
                    include: ["src/**/*.test.ts"],
                    exclude: ["src/**/*.s3.test.ts"],
                    environment: "node",
                    // Contract cases move multi-MiB uploads over real HTTP into fsynced files.
                    testTimeout: 30_000,
                },
            },
            {
                extends: true,
                test: {
                    name: "s3",
                    include: ["src/**/*.s3.test.ts"],
                    environment: "node",
                    globalSetup: ["src/testing/s3-server.ts"],
                    testTimeout: 30_000,
                    hookTimeout: 120_000,
                },
            },
        ],
    },
});
