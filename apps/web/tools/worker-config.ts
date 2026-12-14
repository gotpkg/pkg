// Write the deploy configuration for one server deployment, production or a preview, from the
// Worker config the Cloudflare plugin generated for a build and from the environment.
//
// The generated config is build output, so it is data, not trusted configuration: a
// `build.command` in it would run beside the Cloudflare token, and its routes, bindings and account
// would decide where and with what the Worker deploys. Only its module entry, compatibility
// settings and static assets are kept. Everything else comes from here: the server's bindings, its
// secrets list and its Container, with the names of the target's own resources.
//
// A preview never touches production: its Worker, D1 database and R2 bucket carry a `-preview`
// suffix, and it serves only its own workers.dev host, never a custom domain.
//
//   node tools/worker-config.ts --environment production --database-id <id> \
//       dist/server/wrangler.json > dist/server/wrangler.deploy.json

import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { parseSender } from "@gotpkg/server-api/sender";

export type DeployEnvironment = "production" | "preview";

const PUBLIC_VARIABLES = [
    "PKG_SERVER_ORIGIN",
    "PKG_SERVER_PKG_TEAM_ID",
    "PKG_SERVER_PKG_BUNDLE_ID",
    "PKG_SERVER_EMAIL_FROM",
] as const;

/** Public variables a deployment passes only when the environment sets them. */
const OPTIONAL_VARIABLES = ["PKG_SERVER_DEVICE_LIMIT"] as const;

export type PublicVariables = Record<(typeof PUBLIC_VARIABLES)[number], string> &
    Partial<Record<(typeof OPTIONAL_VARIABLES)[number], string>>;

export interface DeployTarget {
    environment: DeployEnvironment;
    /** The production Worker's name; a preview's resources append `-preview`. */
    baseName: string;
    accountId: string;
    /** The id of the target's own D1 database (see {@link resourceNames}). */
    d1DatabaseId: string;
    variables: PublicVariables;
}

export const SECRETS = [
    "PKG_SERVER_AUTH_SECRET",
    "PKG_SERVER_ADMIN_EMAIL",
    "PKG_SERVER_APNS_KEY_ID",
    "PKG_SERVER_APNS_TEAM_ID",
    "PKG_SERVER_APNS_PRIVATE_KEY",
];

/** Secrets uploaded only when set: App Store Connect and enrollment-profile signing. */
export const OPTIONAL_SECRETS = [
    "PKG_SERVER_APP_STORE_CONNECT_ISSUER_ID",
    "PKG_SERVER_APP_STORE_CONNECT_KEY_ID",
    "PKG_SERVER_APP_STORE_CONNECT_PRIVATE_KEY",
    "PKG_SERVER_PROFILE_SIGNING_CERTIFICATE",
    "PKG_SERVER_PROFILE_SIGNING_KEY",
];

/** The deploy config this tool writes; the build's config contributes only its entry and assets. */
export interface WorkerDeployConfig {
    name: string;
    account_id: string;
    main: string;
    compatibility_date: string;
    compatibility_flags: string[];
    no_bundle?: boolean;
    rules?: Array<{ type: string; globs: string[]; fallthrough?: boolean }>;
    assets: { binding: string; directory: string };
    workers_dev: boolean;
    preview_urls: false;
    routes: Array<{ pattern: string; custom_domain: true }>;
    observability: { enabled: true; logs: { enabled: true; invocation_logs: false } };
    limits: { cpu_ms: number };
    vars: PublicVariables & { PKG_SERVER_STORAGE: "r2" };
    secrets: { required: string[] };
    d1_databases: Array<{
        binding: "D1";
        database_name: string;
        database_id: string;
        migrations_dir: string;
        migrations_pattern: string;
    }>;
    r2_buckets: Array<{ binding: "R2"; bucket_name: string }>;
    send_email: Array<{ name: "EMAIL"; allowed_sender_addresses: string[] }>;
    triggers: { crons: string[] };
    /**
     * Durable Object scheduling: ApnsSender starts the named image and sets the instance size and
     * environment in code (src/workers/apns-sender.ts). The policy has no instance cap; the Worker
     * addresses a single instance.
     */
    containers: Array<{
        class_name: "ApnsSender";
        scheduling_policy: "durable_object";
        images: {
            sender: {
                dockerfile: string;
                build_context: string;
                build_vars: Record<string, string>;
            };
        };
    }>;
    durable_objects: { bindings: Array<{ name: "APNS_SENDER"; class_name: "ApnsSender" }> };
    migrations: Array<{ tag: string; new_sqlite_classes: string[] }>;
}

// Paths are relative to the deploy config, which sits beside the generated one in
// apps/web/dist/server/.
const MIGRATIONS_DIR = "../../../../services/api/drizzle";
const MODULE_NAME = /^[\w-]+\.m?js$/;
const ASSETS_DIRECTORY = "../client";
// Astro's Cloudflare runtime serves static files, and answers paths no page matches, through
// `env.ASSETS`; without the binding every such request throws.
const ASSETS_BINDING = "ASSETS";
// The most CPU time Cloudflare allows one request; its default is 30 seconds. Publishing reads the
// whole staged IPA back from R2 to check its SHA-256 in a single request, which costs 14 to 16
// seconds of CPU a GiB: a 3.6 GB IPA took 57 seconds and failed with error 1102 under the default.
const CPU_LIMIT_MS = 300_000;

export function resourceNames(environment: DeployEnvironment, baseName: string) {
    const name = environment === "preview" ? `${baseName}-preview` : baseName;
    return { worker: name, database: name, bucket: name };
}

function record(value: unknown, what: string): Record<string, unknown> {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new Error(`${what} must be an object`);
    }
    return value as Record<string, unknown>;
}

function strings(value: unknown, what: string): string[] {
    if (!Array.isArray(value) || !value.every(item => typeof item === "string")) {
        throw new Error(`${what} must be a list of strings`);
    }
    return value;
}

/** The parts of the build's config a deployment keeps, after checking each. */
function buildOutput(generated: unknown) {
    const config = record(generated, "the config");
    const { main, compatibility_date, compatibility_flags = [], no_bundle, rules } = config;
    if (typeof main !== "string" || !MODULE_NAME.test(main)) {
        throw new Error(
            `main must be a module file beside the config, not ${JSON.stringify(main)}`,
        );
    }
    if (typeof compatibility_date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(compatibility_date)) {
        throw new Error("compatibility_date must be a YYYY-MM-DD date");
    }
    if (record(config.assets, "assets").directory !== ASSETS_DIRECTORY) {
        throw new Error(`assets.directory must be ${ASSETS_DIRECTORY}`);
    }
    return {
        main,
        compatibility_date,
        compatibility_flags: strings(compatibility_flags, "compatibility_flags"),
        ...(typeof no_bundle === "boolean" ? { no_bundle } : {}),
        ...(rules === undefined ? {} : { rules: ruleList(rules) }),
        assets: { binding: ASSETS_BINDING, directory: ASSETS_DIRECTORY },
    };
}

function ruleList(rules: unknown): NonNullable<WorkerDeployConfig["rules"]> {
    if (!Array.isArray(rules)) {
        throw new Error("rules must be a list");
    }
    return rules.map((rule, index) => {
        const { type, globs, fallthrough } = record(rule, `rules[${index}]`);
        if (typeof type !== "string") {
            throw new Error(`rules[${index}].type must be a string`);
        }
        return {
            type,
            globs: strings(globs, `rules[${index}].globs`),
            ...(typeof fallthrough === "boolean" ? { fallthrough } : {}),
        };
    });
}

/**
 * The address the Worker may send email from: PKG_SERVER_EMAIL_FROM's, after checking it has one.
 */
function senderAddress(target: DeployTarget): string {
    const from = target.variables.PKG_SERVER_EMAIL_FROM;
    const sender = parseSender(from);
    if (sender === null) {
        throw new Error(
            `PKG_SERVER_EMAIL_FROM must be an address or Name <address>, not ${JSON.stringify(from)}`,
        );
    }
    return sender.address;
}

/** The origin's host, after checking it is a bare https origin the deployment may serve. */
function originHost(target: DeployTarget, worker: string): string {
    const origin = target.variables.PKG_SERVER_ORIGIN;
    const url = URL.parse(origin);
    const bare =
        url !== null && url.protocol === "https:" && url.origin === origin.replace(/\/$/, "");
    if (target.environment === "preview") {
        const ownHost =
            url?.hostname.split(".")[0] === worker && url.hostname.endsWith(".workers.dev");
        if (!bare || !ownHost) {
            throw new Error(
                `A preview origin must be https://${worker}.<your subdomain>.workers.dev, not ${origin}`,
            );
        }
    } else if (!bare) {
        throw new Error(
            `PKG_SERVER_ORIGIN must be an https origin without a path, not ${JSON.stringify(origin)}`,
        );
    }
    return url!.hostname;
}

export function deployConfig(generated: unknown, target: DeployTarget): WorkerDeployConfig {
    const missing = PUBLIC_VARIABLES.filter(name => target.variables[name].trim() === "");
    if (missing.length > 0) {
        throw new Error(`Set ${missing.join(", ")} for the ${target.environment} deployment`);
    }
    const names = resourceNames(target.environment, target.baseName);
    const host = originHost(target, names.worker);
    const sender = senderAddress(target);
    const preview = target.environment === "preview";
    return {
        name: names.worker,
        account_id: target.accountId,
        ...buildOutput(generated),
        workers_dev: preview,
        preview_urls: false,
        routes: preview ? [] : [{ pattern: host, custom_domain: true }],
        observability: { enabled: true, logs: { enabled: true, invocation_logs: false } },
        limits: { cpu_ms: CPU_LIMIT_MS },
        vars: { ...target.variables, PKG_SERVER_STORAGE: "r2" },
        secrets: { required: [...SECRETS] },
        d1_databases: [
            {
                binding: "D1",
                database_name: names.database,
                database_id: target.d1DatabaseId,
                migrations_dir: MIGRATIONS_DIR,
                migrations_pattern: `${MIGRATIONS_DIR}/*/migration.sql`,
            },
        ],
        r2_buckets: [{ binding: "R2", bucket_name: names.bucket }],
        send_email: [{ name: "EMAIL", allowed_sender_addresses: [sender] }],
        triggers: { crons: ["* * * * *"] },
        containers: [
            {
                class_name: "ApnsSender",
                scheduling_policy: "durable_object",
                images: {
                    sender: {
                        dockerfile: "../../../server/Dockerfile",
                        build_context: "../../../..",
                        build_vars: { PKG_SERVER_IMAGE_ROLE: "apns-sender" },
                    },
                },
            },
        ],
        durable_objects: { bindings: [{ name: "APNS_SENDER", class_name: "ApnsSender" }] },
        migrations: [{ tag: "v1", new_sqlite_classes: ["ApnsSender"] }],
    };
}

/** The deploy target the environment describes. */
export function targetFromEnvironment(
    environment: DeployEnvironment,
    d1DatabaseId: string,
    env: Readonly<Record<string, string | undefined>>,
): DeployTarget {
    const accountId = env.CLOUDFLARE_ACCOUNT_ID ?? "";
    if (!/^[0-9a-f]{32}$/.test(accountId)) {
        throw new Error("Set CLOUDFLARE_ACCOUNT_ID to the account's 32-character id");
    }
    const variables = Object.fromEntries([
        ...PUBLIC_VARIABLES.map(name => [name, env[name] ?? ""]),
        ...OPTIONAL_VARIABLES.flatMap(name => (env[name] ? [[name, env[name]]] : [])),
    ]) as PublicVariables;
    return {
        environment,
        baseName: env.PKG_SERVER_WORKER_NAME || "pkg-server",
        accountId,
        d1DatabaseId,
        variables,
    };
}

if (import.meta.main) {
    const { values, positionals } = parseArgs({
        options: { environment: { type: "string" }, "database-id": { type: "string" } },
        allowPositionals: true,
    });
    const [path] = positionals;
    const environment = values.environment;
    if (
        (environment !== "production" && environment !== "preview") ||
        !values["database-id"] ||
        path === undefined
    ) {
        console.error(
            "usage: node tools/worker-config.ts --environment production|preview --database-id <id> <generated-config.json>",
        );
        process.exit(2);
    }
    const generated: unknown = JSON.parse(readFileSync(path, "utf8"));
    const target = targetFromEnvironment(environment, values["database-id"], process.env);
    process.stdout.write(`${JSON.stringify(deployConfig(generated, target), null, 4)}\n`);
}
