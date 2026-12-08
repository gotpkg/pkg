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
    STORE_ORIGIN: "https://store.example.com",
    STORE_NAME: "Example Store",
    STORE_PKG_TEAM_ID: "ABCDE12345",
    STORE_PKG_BUNDLE_ID: "com.example.pkg",
    STORE_AUTH_SECRET: "x".repeat(40),
    STORE_ADMIN_EMAIL: "owner@example.com",
    STORE_RESEND_API_KEY: "re_test",
    STORE_EMAIL_FROM: "Store <store@example.com>",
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
            [{ name: "pkg-store", uuid: "prod-id" }],
            ["pkg-store"],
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
        expect(config.vars.STORE_EMAIL_FROM).toBe("Store <store@example.com>");
        expect(config.send_email).toEqual([
            { name: "EMAIL", allowed_sender_addresses: ["store@example.com"] },
        ]);
        // The Worker sends through Email Service: a Resend key in the environment stays there.
        expect(Object.keys(run.uploaded[0]!).sort()).toEqual([
            "STORE_ADMIN_EMAIL",
            "STORE_AUTH_SECRET",
        ]);
        expect(run.wasRemoved()).toBe(true);
    });

    test("creates a preview's own database and bucket, never production's", async () => {
        const { calls, wrangler } = fakeWrangler(
            [{ name: "pkg-store", uuid: "prod-id" }],
            ["pkg-store"],
        );
        const run = options(wrangler, {
            environment: "preview",
            env: { ...env, STORE_ORIGIN: "https://pkg-store-preview.example.workers.dev" },
        });

        await deploy(run.deployOptions);

        expect(calls).toContainEqual(["d1", "create", "pkg-store-preview"]);
        expect(calls).toContainEqual(["r2", "bucket", "create", "pkg-store-preview"]);
        const config = JSON.parse(readFileSync(run.deployOptions.configPath, "utf8"));
        expect(config.name).toBe("pkg-store-preview");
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
        const { wrangler } = fakeWrangler([{ name: "pkg-store", uuid: "prod-id" }], ["pkg-store"]);
        const run = options(wrangler, { fetch: async () => new Response("", { status: 503 }) });

        await expect(deploy(run.deployOptions)).rejects.toThrow(/api\/health answered 503/);
    });

    test("stops at the first failing Wrangler call and still deletes the secrets file", async () => {
        const failing: Wrangler = args =>
            args[0] === "deploy"
                ? { status: 1, stdout: "" }
                : fakeWrangler([{ name: "pkg-store", uuid: "prod-id" }], ["pkg-store"]).wrangler(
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
