// The Worker `tools/export-openapi.ts` runs to build the canonical document exactly as the server
// serves it at /api/openapi.json, from Better Auth over an offline server context.
import { buildCanonicalDocument } from "../src/api/canonical";
import { createAuth } from "../src/auth/auth";
import { offlineServerContext } from "./offline-context";

export default {
    async fetch() {
        const auth = createAuth({
            context: offlineServerContext(),
            clientAddressHeader: "cf-connecting-ip",
        });
        return Response.json(await buildCanonicalDocument(auth));
    },
} satisfies ExportedHandler;
