// Writes the canonical OpenAPI document, what the server serves at /api/openapi.json, to a file:
// `mise run server:generate` keeps openapi.canonical.json current, and `server:generate:check`
// compares it. It runs tools/openapi-worker.ts in workerd through Wrangler, with a throwaway local
// D1 database that is not kept.
//
//   node tools/export-openapi.ts [output, default openapi.canonical.json]
import { writeFileSync } from "node:fs";
import { unstable_startWorker } from "wrangler";

const [output = "openapi.canonical.json"] = process.argv.slice(2);

const worker = await unstable_startWorker({
    config: "wrangler.jsonc",
    entrypoint: "tools/openapi-worker.ts",
    dev: { persist: false, watch: false, inspector: false, logLevel: "warn" },
});
try {
    const response = await worker.fetch("http://localhost/");
    if (!response.ok) {
        throw new Error(`The OpenAPI worker answered ${response.status}: ${await response.text()}`);
    }
    // As committed: 4-space JSON with a final newline.
    writeFileSync(output, `${JSON.stringify(await response.json(), null, 4)}\n`);
} finally {
    await worker.dispose();
}
