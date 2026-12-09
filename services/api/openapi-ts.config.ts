import { defineConfig } from "@hey-api/openapi-ts";
import { defineConfig as hono } from "@roonieone/hey-api-hono";

// The server side: `mise run server:generate` writes src/api/generated/ from the hand-written
// openapi.json: its types, the Zod schemas the routes validate with, and the Hono routes the
// handlers plug into. Responses are validated too, so the server cannot send a status, media type
// or body the document does not allow.
//
// The generator refuses binary request bodies and HEAD operations, so the operations that take
// raw bytes and the /dl capability routes are registered by hand (src/api/binary.ts, src/dl/).
export default defineConfig({
    input: "./openapi.json",
    output: "./src/api/generated",
    parser: {
        filters: {
            operations: {
                exclude: [
                    "PUT /me/image",
                    "PUT /uploads/{uploadId}/parts/{partNumber}",
                    "PUT /uploads/{uploadId}/artwork",
                    "POST /device-enrollments/responses",
                    "GET /dl/{token}/manifest.plist",
                    "HEAD /dl/{token}/manifest.plist",
                    "GET /dl/{token}/app.ipa",
                    "HEAD /dl/{token}/app.ipa",
                ],
            },
        },
    },
    plugins: [
        "@hey-api/typescript",
        { name: "zod", requests: true, responses: true },
        hono({ validation: "standard", strictResponses: true, validateResponses: true }),
    ],
});
