// Operator recovery on Workers (`mise run server:recover -- [--email <address>] [--dry-run]`, or
// `server:recover:preview`): runs tools/recovery-worker.ts locally in workerd, bound to the
// deployment's remote D1 database and R2 bucket and to Cloudflare Email Service, with the server's
// configuration from the environment (Varlock supplies it). Needs Cloudflare credentials that can
// read and write that D1 database. There is no HTTP route for this.
//
//   node tools/recover-account.ts [--environment production|preview] [--email <address>] [--dry-run]
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { experimental_readRawConfig, unstable_startWorker } from "wrangler";

import { parseSender } from "../src/email/sender.ts";

export type RecoveryEnvironment = "production" | "preview";

export interface CommandResult {
    status: number;
    stdout: string;
}

/** Runs `wrangler` with arguments; injected so tests can answer for it. */
export type Wrangler = (args: string[]) => CommandResult;

/** The deployment's own D1 database and R2 bucket, and the address its email comes from. */
export interface RecoveryTarget {
    environment: RecoveryEnvironment;
    database: { name: string; id: string };
    bucket: string;
    senderAddress: string;
}

export const USAGE =
    "Usage: node tools/recover-account.ts [--environment production|preview] [--email <address>] [--dry-run]";

/**
 * The names of a deployment's resources. apps/web/tools/worker-config.ts (`resourceNames`) owns
 * this rule, and its deploy creates them; services/api cannot import the web app, so the rule is
 * repeated here: production's Worker, D1 database and R2 bucket share PKG_SERVER_WORKER_NAME
 * (default pkg-server), and a preview's append `-preview`.
 */
export function resourceNames(environment: RecoveryEnvironment, baseName: string) {
    const name = environment === "preview" ? `${baseName}-preview` : baseName;
    return { database: name, bucket: name };
}

/** The target environment and the arguments the recovery command itself takes, or a usage error. */
export function parseRecoveryArguments(
    argv: readonly string[],
): { environment: RecoveryEnvironment; command: string[] } | { error: string } {
    let values;
    try {
        ({ values } = parseArgs({
            args: [...argv],
            options: {
                environment: { type: "string", default: "production" },
                email: { type: "string" },
                "dry-run": { type: "boolean", default: false },
            },
            strict: true,
        }));
    } catch (error) {
        return { error: error instanceof Error ? error.message : String(error) };
    }
    const { environment, email } = values;
    if (environment !== "production" && environment !== "preview") {
        return { error: `--environment must be production or preview, not ${environment}` };
    }
    const command = [
        ...(email === undefined ? [] : ["--email", email]),
        ...(values["dry-run"] ? ["--dry-run"] : []),
    ];
    return { environment, command };
}

/** The deployment's database, found by name through Wrangler, its bucket and its sender. */
export function resolveTarget(
    wrangler: Wrangler,
    environment: RecoveryEnvironment,
    env: Readonly<Record<string, string | undefined>>,
): RecoveryTarget {
    const sender = parseSender(env.PKG_SERVER_EMAIL_FROM ?? "");
    if (sender === null) {
        throw new Error(
            "Set PKG_SERVER_EMAIL_FROM to the server's sender, an address or Name <address>: the recovery emails a sign-in link from it",
        );
    }
    const names = resourceNames(environment, env.PKG_SERVER_WORKER_NAME || "pkg-server");
    const listed = wrangler(["d1", "list", "--json"]);
    if (listed.status !== 0) {
        throw new Error(
            `wrangler d1 list failed (exit ${listed.status}); check the Cloudflare credentials`,
        );
    }
    const databases: unknown = JSON.parse(listed.stdout);
    const id = Array.isArray(databases)
        ? databases.filter(isListedDatabase).find(database => database.name === names.database)
              ?.uuid
        : undefined;
    if (id === undefined) {
        throw new Error(
            `The account has no D1 database named ${names.database}; deploy the ${environment} server first, or set PKG_SERVER_WORKER_NAME to the deployment's name`,
        );
    }
    return {
        environment,
        database: { name: names.database, id },
        bucket: names.bucket,
        senderAddress: sender.address,
    };
}

function isListedDatabase(value: unknown): value is { name: string; uuid: string } {
    return (
        typeof value === "object" &&
        value !== null &&
        "name" in value &&
        typeof value.name === "string" &&
        "uuid" in value &&
        typeof value.uuid === "string"
    );
}

/** The Worker config that runs tools/recovery-worker.ts against the deployment's resources. */
export function recoveryWorkerConfig(
    target: RecoveryTarget,
    compatibility: { compatibility_date: string; compatibility_flags: string[] },
): Record<string, unknown> {
    return {
        name: "pkg-server-recovery",
        main: join(toolsDirectory(), "recovery-worker.ts"),
        ...compatibility,
        d1_databases: [
            {
                binding: "D1",
                database_name: target.database.name,
                database_id: target.database.id,
                remote: true,
            },
        ],
        r2_buckets: [{ binding: "R2", bucket_name: target.bucket, remote: true }],
        send_email: [
            { name: "EMAIL", allowed_sender_addresses: [target.senderAddress], remote: true },
        ],
    };
}

function toolsDirectory(): string {
    return dirname(fileURLToPath(import.meta.url));
}

async function main(argv: readonly string[]): Promise<number> {
    const parsed = parseRecoveryArguments(argv);
    if ("error" in parsed) {
        console.error(`${parsed.error}\n${USAGE}`);
        return 2;
    }
    const wrangler: Wrangler = args => {
        const result = spawnSync(resolve(toolsDirectory(), "../node_modules/.bin/wrangler"), args, {
            encoding: "utf8",
            stdio: ["inherit", "pipe", "inherit"],
        });
        return { status: result.status ?? 1, stdout: result.stdout ?? "" };
    };
    const target = resolveTarget(wrangler, parsed.environment, process.env);
    // services/api/wrangler.jsonc keeps its compatibility settings in step with the deployed Worker's.
    const { rawConfig } = experimental_readRawConfig({
        config: resolve(toolsDirectory(), "../wrangler.jsonc"),
    });
    const directory = mkdtempSync(join(tmpdir(), "pkg-server-recovery-"));
    const config = join(directory, "wrangler.json");
    writeFileSync(
        config,
        JSON.stringify(
            recoveryWorkerConfig(target, {
                compatibility_date: rawConfig.compatibility_date ?? "",
                compatibility_flags: rawConfig.compatibility_flags ?? [],
            }),
        ),
    );
    // The command line's own variables share the prefix; its token must not reach the Worker.
    const commandLine = new Set([
        "PKG_SERVER_URL",
        "PKG_SERVER_TOKEN",
        "PKG_SERVER_TEST_CREDENTIALS",
    ]);
    const variables = Object.entries(process.env).filter(
        (entry): entry is [string, string] =>
            entry[0].startsWith("PKG_SERVER_") &&
            !commandLine.has(entry[0]) &&
            entry[1] !== undefined,
    );
    const worker = await unstable_startWorker({
        config,
        bindings: Object.fromEntries(
            variables.map(([name, value]) => [name, { type: "secret_text", value }]),
        ),
        dev: { persist: false, watch: false, inspector: false, logLevel: "warn" },
    });
    try {
        const response = await worker.fetch("http://localhost/", {
            method: "POST",
            body: JSON.stringify(parsed.command),
        });
        const outcome = (await response.json()) as CommandResult & {
            exitCode: number;
            stderr: string;
        };
        process.stdout.write(outcome.stdout);
        process.stderr.write(outcome.stderr);
        return outcome.exitCode;
    } finally {
        await worker.dispose();
        rmSync(directory, { recursive: true, force: true });
    }
}

if (import.meta.main) {
    try {
        process.exitCode = await main(process.argv.slice(2));
    } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
    }
}
