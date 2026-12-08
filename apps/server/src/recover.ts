import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { recoveryCommand } from "@gotpkg/store-api";
import { parseStoreConfig } from "@gotpkg/store-core";

import { openStoreContext } from "./runtime/store-runtime";

// `pkg-store-recover [--email <address>] [--dry-run]`: the operator's account recovery, run with
// the container's own configuration and data volume. It shares the database with a running server
// through SQLite's locking.
const here = dirname(fileURLToPath(import.meta.url));

async function main(): Promise<number> {
    const config = parseStoreConfig(process.env, "node");
    const store = openStoreContext(config, { migrations: join(here, "drizzle") });
    try {
        const outcome = await recoveryCommand(store.context, process.argv.slice(2));
        process.stdout.write(outcome.stdout);
        process.stderr.write(outcome.stderr);
        return outcome.exitCode;
    } finally {
        await store.close();
    }
}

main().then(
    code => {
        process.exitCode = code;
    },
    (error: unknown) => {
        console.error(error instanceof Error ? error.message : error);
        process.exitCode = 1;
    },
);
