// Deploy the built Worker (dist/server/) to production or to the preview, as one product: its own
// D1 database (created when missing) migrated first, its own private R2 bucket, the Worker with
// its secrets and APNs Container, then a check of the canonical origin. Run from apps/web/ after
// `mise run server:build:workers`, with CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, the public
// PKG_SERVER_* variables and the secrets in the environment (Varlock supplies them).
//
//   node tools/deploy.ts --environment production|preview [--dry-run]
//
// `--dry-run` needs no credentials and changes nothing: it writes the deploy configuration with a
// placeholder database id and asks Wrangler to validate the upload.

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

import {
    deployConfig,
    type DeployEnvironment,
    OPTIONAL_SECRETS,
    resourceNames,
    SECRETS,
    targetFromEnvironment,
} from "./worker-config.ts";

export interface CommandResult {
    status: number;
    stdout: string;
}

/** Runs `wrangler` with arguments; injected so tests can record the calls. */
export type Wrangler = (args: string[]) => CommandResult;

export interface DeployOptions {
    environment: DeployEnvironment;
    dryRun: boolean;
    env: Readonly<Record<string, string | undefined>>;
    wrangler: Wrangler;
    /** The build's generated config, dist/server/wrangler.json. */
    generated: unknown;
    /** Where to write the deploy config; it must sit beside the generated one. */
    configPath: string;
    /** Writes the secrets file Wrangler uploads and returns its path; deleted afterwards. */
    writeSecrets: (secrets: Record<string, string>) => { path: string; remove(): void };
    fetch: typeof globalThis.fetch;
}

const PLACEHOLDER_DATABASE_ID = "00000000-0000-0000-0000-000000000000";

function must(result: CommandResult, what: string): string {
    if (result.status !== 0) {
        throw new Error(`wrangler ${what} failed (exit ${result.status})`);
    }
    return result.stdout;
}

/** The id of the named D1 database, creating it when the account has none by that name. */
function databaseId(wrangler: Wrangler, name: string): string {
    const find = () => {
        const databases = JSON.parse(must(wrangler(["d1", "list", "--json"]), "d1 list")) as Array<{
            name: string;
            uuid: string;
        }>;
        return databases.find(database => database.name === name)?.uuid;
    };
    const existing = find();
    if (existing !== undefined) {
        return existing;
    }
    must(wrangler(["d1", "create", name]), "d1 create");
    const created = find();
    if (created === undefined) {
        throw new Error(`D1 database ${name} was created but is not listed`);
    }
    return created;
}

function ensureBucket(wrangler: Wrangler, name: string): void {
    if (wrangler(["r2", "bucket", "info", name]).status !== 0) {
        must(wrangler(["r2", "bucket", "create", name]), "r2 bucket create");
    }
}

export async function deploy(options: DeployOptions): Promise<void> {
    const { environment, dryRun, env, wrangler } = options;
    const names = resourceNames(environment, env.PKG_SERVER_WORKER_NAME || "pkg-server");
    const id = dryRun ? PLACEHOLDER_DATABASE_ID : databaseId(wrangler, names.database);
    const config = deployConfig(options.generated, targetFromEnvironment(environment, id, env));
    writeFileSync(options.configPath, `${JSON.stringify(config, null, 4)}\n`);
    if (dryRun) {
        must(wrangler(["deploy", "--dry-run", "--config", options.configPath]), "deploy --dry-run");
        return;
    }
    ensureBucket(wrangler, names.bucket);
    must(
        wrangler([
            "d1",
            "migrations",
            "apply",
            names.database,
            "--remote",
            "--config",
            options.configPath,
        ]),
        "d1 migrations apply",
    );
    const secrets = Object.fromEntries(
        [...SECRETS, ...OPTIONAL_SECRETS].flatMap(name => (env[name] ? [[name, env[name]]] : [])),
    );
    const file = options.writeSecrets(secrets);
    try {
        must(
            wrangler(["deploy", "--config", options.configPath, "--secrets-file", file.path]),
            "deploy",
        );
    } finally {
        file.remove();
    }
    const health = await options.fetch(new URL("/api/health", config.vars.PKG_SERVER_ORIGIN));
    if (!health.ok) {
        throw new Error(
            `${config.vars.PKG_SERVER_ORIGIN}/api/health answered ${health.status} after the deploy`,
        );
    }
    const { version } = (await health.json()) as { version: string };
    console.log(`Deployed ${names.worker} ${version} at ${config.vars.PKG_SERVER_ORIGIN}`);
}

if (import.meta.main) {
    const { values } = parseArgs({
        options: {
            environment: { type: "string" },
            "dry-run": { type: "boolean", default: false },
        },
    });
    const environment = values.environment;
    if (environment !== "production" && environment !== "preview") {
        console.error("usage: node tools/deploy.ts --environment production|preview [--dry-run]");
        process.exit(2);
    }
    await deploy({
        environment,
        dryRun: values["dry-run"] ?? false,
        env: process.env,
        wrangler: args => {
            const result = spawnSync("node_modules/.bin/wrangler", args, {
                encoding: "utf8",
                stdio: ["inherit", "pipe", "inherit"],
            });
            process.stdout.write(result.stdout ?? "");
            return { status: result.status ?? 1, stdout: result.stdout ?? "" };
        },
        generated: JSON.parse(readFileSync("dist/server/wrangler.json", "utf8")),
        configPath: "dist/server/wrangler.deploy.json",
        writeSecrets: secrets => {
            const directory = mkdtempSync(join(tmpdir(), "pkg-server-secrets-"));
            const path = join(directory, "secrets.json");
            writeFileSync(path, JSON.stringify(secrets), { mode: 0o600 });
            return { path, remove: () => rmSync(directory, { recursive: true, force: true }) };
        },
        fetch: globalThis.fetch,
    });
}
