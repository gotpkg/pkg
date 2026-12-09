import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, test } from "vitest";

import { deploy, type DeployOptions, type Wrangler } from "./deploy";

const generated = {
    main: "entry.mjs",
    compatibility_date: "2026-11-01",
    compatibility_flags: ["nodejs_compat"],
    assets: { directory: "../client" },
};

const env = {
    CLOUDFLARE_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
    PKG_SERVER_ORIGIN: "https://pkg.example.com",
    PKG_SERVER_PKG_TEAM_ID: "ABCDE12345",
    PKG_SERVER_PKG_BUNDLE_ID: "com.example.pkg",
    PKG_SERVER_AUTH_SECRET: "x".repeat(40),
    PKG_SERVER_ADMIN_EMAIL: "owner@example.com",
    PKG_SERVER_RESEND_API_KEY: "re_test",
    PKG_SERVER_EMAIL_FROM: "pkg <pkg@example.com>",
    UNRELATED_SECRET: "never uploaded",
};

/** A recording Wrangler over an account that holds `databases` and `buckets`. */
function fakeWrangler(databases: Array<{ name: string; uuid: string }>, buckets: string[]) {
    const calls: string[][] = [];
    const wrangler: Wrangler = args => {
        calls.push(args);
        const [command, sub, name] = args;
        if (command === "d1" && sub === "list") {
            return { status: 0, stdout: JSON.stringify(databases) };
        }
        if (command === "d1" && sub === "create") {
            databases.push({ name: name!, uuid: "new-database-id" });
        }
        if (command === "r2" && name === "info") {
            return { status: buckets.includes(args[3]!) ? 0 : 1, stdout: "" };
        }
        return { status: 0, stdout: "" };
    };
    return { calls, wrangler };
}

function options(wrangler: Wrangler, overrides: Partial<DeployOptions> = {}) {
    const directory = mkdtempSync(join(tmpdir(), "deploy-test-"));
    const uploaded: Array<Record<string, string>> = [];
    let removed = false;
    const deployOptions: DeployOptions = {
        environment: "production",
        dryRun: false,
        env,
        wrangler,
        generated,
        configPath: join(directory, "wrangler.deploy.json"),
        writeSecrets: secrets => {
            uploaded.push(secrets);
            return {
                path: join(directory, "secrets.json"),
                remove: () => {
                    removed = true;
                },
            };
        },
        fetch: async () => Response.json({ status: "ok", version: "1.2.3" }),
        ...overrides,
    };
    return { deployOptions, uploaded, wasRemoved: () => removed };
}

describe("deploy", () => {
    test("migrates the target's database before deploying the Worker with its secrets", async () => {
        const { calls, wrangler } = fakeWrangler(
            [{ name: "pkg-server", uuid: "prod-id" }],
            ["pkg-server"],
        );
        const run = options(wrangler);

        await deploy(run.deployOptions);

        expect(calls.map(call => call.slice(0, 3).join(" "))).toEqual([
            "d1 list --json",
            "r2 bucket info",
            "d1 migrations apply",
            "deploy --config " + run.deployOptions.configPath,
        ]);
        expect(calls[2]).toContain("--remote");
        const config = JSON.parse(readFileSync(run.deployOptions.configPath, "utf8"));
        expect(config.d1_databases[0].database_id).toBe("prod-id");
        expect(config.vars.PKG_SERVER_EMAIL_FROM).toBe("pkg <pkg@example.com>");
        expect(config.send_email).toEqual([
            { name: "EMAIL", allowed_sender_addresses: ["pkg@example.com"] },
        ]);
        // The Worker sends through Email Service: a Resend key in the environment stays there.
        expect(Object.keys(run.uploaded[0]!).sort()).toEqual([
            "PKG_SERVER_ADMIN_EMAIL",
            "PKG_SERVER_AUTH_SECRET",
        ]);
        expect(run.wasRemoved()).toBe(true);
    });

    test("uploads the optional App Store Connect and profile-signing secrets that are set", async () => {
        const { wrangler } = fakeWrangler(
            [{ name: "pkg-server", uuid: "prod-id" }],
            ["pkg-server"],
        );
        const run = options(wrangler, {
            env: {
                ...env,
                PKG_SERVER_APP_STORE_CONNECT_ISSUER_ID: "issuer",
                PKG_SERVER_APP_STORE_CONNECT_KEY_ID: "KEY1234567",
                PKG_SERVER_APP_STORE_CONNECT_PRIVATE_KEY: "-----BEGIN PRIVATE KEY-----",
                PKG_SERVER_PROFILE_SIGNING_CERTIFICATE: "-----BEGIN CERTIFICATE-----",
                PKG_SERVER_PROFILE_SIGNING_KEY: "",
            },
        });

        await deploy(run.deployOptions);

        expect(Object.keys(run.uploaded[0]!).sort()).toEqual([
            "PKG_SERVER_ADMIN_EMAIL",
            "PKG_SERVER_APP_STORE_CONNECT_ISSUER_ID",
            "PKG_SERVER_APP_STORE_CONNECT_KEY_ID",
            "PKG_SERVER_APP_STORE_CONNECT_PRIVATE_KEY",
            "PKG_SERVER_AUTH_SECRET",
            "PKG_SERVER_PROFILE_SIGNING_CERTIFICATE",
        ]);
        const config = JSON.parse(readFileSync(run.deployOptions.configPath, "utf8"));
        expect(config.secrets.required).not.toContain("PKG_SERVER_APP_STORE_CONNECT_KEY_ID");
    });

    test("passes the device limit as a public variable only when it is set", async () => {
        const { wrangler } = fakeWrangler(
            [{ name: "pkg-server", uuid: "prod-id" }],
            ["pkg-server"],
        );
        const limited = options(wrangler, { env: { ...env, PKG_SERVER_DEVICE_LIMIT: "8" } });
        await deploy(limited.deployOptions);
        const config = JSON.parse(readFileSync(limited.deployOptions.configPath, "utf8"));
        expect(config.vars.PKG_SERVER_DEVICE_LIMIT).toBe("8");

        const plain = options(wrangler);
        await deploy(plain.deployOptions);
        const unlimited = JSON.parse(readFileSync(plain.deployOptions.configPath, "utf8"));
        expect(unlimited.vars).not.toHaveProperty("PKG_SERVER_DEVICE_LIMIT");
    });

    test("creates a preview's own database and bucket, never production's", async () => {
        const { calls, wrangler } = fakeWrangler(
            [{ name: "pkg-server", uuid: "prod-id" }],
            ["pkg-server"],
        );
        const run = options(wrangler, {
            environment: "preview",
            env: { ...env, PKG_SERVER_ORIGIN: "https://pkg-server-preview.example.workers.dev" },
        });

        await deploy(run.deployOptions);

        expect(calls).toContainEqual(["d1", "create", "pkg-server-preview"]);
        expect(calls).toContainEqual(["r2", "bucket", "create", "pkg-server-preview"]);
        const config = JSON.parse(readFileSync(run.deployOptions.configPath, "utf8"));
        expect(config.name).toBe("pkg-server-preview");
        expect(config.d1_databases[0].database_id).toBe("new-database-id");
        expect(JSON.stringify(calls)).not.toContain("prod-id");
    });

    test("a dry run touches no account and only validates the upload", async () => {
        const { calls, wrangler } = fakeWrangler([], []);
        const run = options(wrangler, { dryRun: true });

        await deploy(run.deployOptions);

        expect(calls).toEqual([["deploy", "--dry-run", "--config", run.deployOptions.configPath]]);
        expect(run.uploaded).toEqual([]);
    });

    test("fails when the canonical origin does not answer after the deploy", async () => {
        const { wrangler } = fakeWrangler(
            [{ name: "pkg-server", uuid: "prod-id" }],
            ["pkg-server"],
        );
        const run = options(wrangler, { fetch: async () => new Response("", { status: 503 }) });

        await expect(deploy(run.deployOptions)).rejects.toThrow(/api\/health answered 503/);
    });

    test("stops at the first failing Wrangler call and still deletes the secrets file", async () => {
        const failing: Wrangler = args =>
            args[0] === "deploy"
                ? { status: 1, stdout: "" }
                : fakeWrangler([{ name: "pkg-server", uuid: "prod-id" }], ["pkg-server"]).wrangler(
                      args,
                  );
        const run = options(failing);

        await expect(deploy(run.deployOptions)).rejects.toThrow(/wrangler deploy failed/);
        expect(run.wasRemoved()).toBe(true);
    });

    test("runs under Node as the mise tasks start it", () => {
        const run = spawnSync(process.execPath, ["tools/deploy.ts"], {
            cwd: join(import.meta.dirname, ".."),
            encoding: "utf8",
        });

        expect(run.stderr).toContain("usage: node tools/deploy.ts");
        expect(run.status).toBe(2);
    });
});
