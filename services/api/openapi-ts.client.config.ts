import { defineConfig } from "@hey-api/openapi-ts";

// The client side: the TypeScript client the contract suite calls the store with, generated from
// the canonical document (openapi.canonical.json, what the store serves at /api/openapi.json)
// exactly as any outside client would be.
export default defineConfig({
    input: "./openapi.canonical.json",
    output: "./src/client/generated",
    plugins: ["@hey-api/typescript", "@hey-api/client-fetch", "@hey-api/sdk"],
});
