import { defineConfig } from "@hey-api/openapi-ts";

// The pages' client: types, an SDK and TanStack Query options for every store operation and
// Better Auth endpoint in the API's canonical document. Generated code is committed and never
// edited; `mise run store:generate` rewrites it.
export default defineConfig({
    input: "../../services/api/openapi.canonical.json",
    output: "./src/api/generated",
    plugins: [
        "@hey-api/typescript",
        "@hey-api/client-fetch",
        "@hey-api/sdk",
        "@tanstack/react-query",
    ],
});
