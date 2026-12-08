// Operator recovery on Workers (`mise run store:recover -- [--email <address>] [--dry-run]`): runs
// tools/recovery-worker.ts locally in workerd, bound to the deployment's remote D1 database and R2
// bucket, with the store's configuration from the environment (Varlock supplies it). Needs
// Cloudflare credentials that can read and write that D1 database. There is no HTTP route for this.
//
//   node tools/recover-account.ts <path to the deployed wrangler.jsonc> [--email <address>] [--dry-run]
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { experimental_readRawConfig, unstable_startWorker } from "wrangler";

const [deployedConfig, ...argv] = process.argv.slice(2);
if (deployedConfig === undefined) {
    console.error(
        "Usage: node tools/recover-account.ts <wrangler.jsonc> [--email <address>] [--dry-run]",
    );
    process.exit(2);
}

const { rawConfig } = experimental_readRawConfig({ config: resolve(deployedConfig) });
const d1 = rawConfig.d1_databases?.find(binding => binding.binding === "D1");
const r2 = rawConfig.r2_buckets?.find(binding => binding.binding === "R2");
if (d1 === undefined || r2 === undefined) {
    console.error(`${deployedConfig} declares no D1 binding named D1 and R2 binding named R2.`);
    process.exit(2);
}

const directory = mkdtempSync(join(tmpdir(), "pkg-store-recovery-"));
const config = join(directory, "wrangler.json");
writeFileSync(
    config,
    JSON.stringify({
        name: "pkg-store-recovery",
        main: resolve(dirname(new URL(import.meta.url).pathname), "recovery-worker.ts"),
        compatibility_date: rawConfig.compatibility_date,
        compatibility_flags: rawConfig.compatibility_flags,
        d1_databases: [{ ...d1, remote: true }],
        r2_buckets: [{ ...r2, remote: true }],
    }),
);

const variables = Object.fromEntries(
    Object.entries(process.env).filter(
        (entry): entry is [string, string] =>
            entry[0].startsWith("STORE_") && entry[1] !== undefined,
    ),
);
const worker = await unstable_startWorker({
    config,
    bindings: Object.fromEntries(
        Object.entries(variables).map(([name, value]) => [name, { type: "secret_text", value }]),
    ),
    dev: { persist: false, watch: false, inspector: false, logLevel: "warn" },
});
try {
    const response = await worker.fetch("http://localhost/", {
        method: "POST",
        body: JSON.stringify(argv),
    });
    const outcome = (await response.json()) as { exitCode: number; stdout: string; stderr: string };
    process.stdout.write(outcome.stdout);
    process.stderr.write(outcome.stderr);
    process.exitCode = outcome.exitCode;
} finally {
    await worker.dispose();
    rmSync(directory, { recursive: true, force: true });
}
