import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import type { CommandResult, Wrangler } from "./recover-account.ts";

import { parseRecoveryArguments, recoveryWorkerConfig, resolveTarget } from "./recover-account.ts";

const DATABASES = [
    { name: "pkg-server", uuid: "11111111-1111-1111-1111-111111111111" },
    { name: "pkg-server-preview", uuid: "22222222-2222-2222-2222-222222222222" },
    { name: "boxes", uuid: "33333333-3333-3333-3333-333333333333" },
    { name: "boxes-preview", uuid: "44444444-4444-4444-4444-444444444444" },
];

/** A Wrangler that answers `d1 list --json` with these databases and records every call. */
function listing(databases: unknown[], status = 0): Wrangler & { calls: string[][] } {
    const calls: string[][] = [];
    const wrangler = (args: string[]): CommandResult => {
        calls.push(args);
        return { status, stdout: JSON.stringify(databases) };
    };
    return Object.assign(wrangler, { calls });
}

const SENDER = { PKG_SERVER_EMAIL_FROM: "Example Apps <pkg@example.com>" };

describe("recovery target", () => {
    it("finds production's and a preview's own database and bucket by the deploy's names", () => {
        const wrangler = listing(DATABASES);
        expect(resolveTarget(wrangler, "production", SENDER)).toEqual({
            environment: "production",
            database: { name: "pkg-server", id: DATABASES[0]?.uuid },
            bucket: "pkg-server",
            senderAddress: "pkg@example.com",
        });
        expect(
            resolveTarget(wrangler, "preview", { ...SENDER, PKG_SERVER_WORKER_NAME: "boxes" }),
        ).toEqual({
            environment: "preview",
            database: { name: "boxes-preview", id: DATABASES[3]?.uuid },
            bucket: "boxes-preview",
            senderAddress: "pkg@example.com",
        });
        expect(wrangler.calls).toEqual([
            ["d1", "list", "--json"],
            ["d1", "list", "--json"],
        ]);
    });

    it("refuses a deployment whose database does not exist, or a failed listing", () => {
        expect(() =>
            resolveTarget(listing(DATABASES), "preview", {
                ...SENDER,
                PKG_SERVER_WORKER_NAME: "other",
            }),
        ).toThrow(/no D1 database named other-preview/);
        expect(() => resolveTarget(listing([], 1), "production", SENDER)).toThrow(/d1 list failed/);
    });

    it("refuses a missing sender, or one without a valid address, before asking Cloudflare", () => {
        for (const env of [{}, { PKG_SERVER_EMAIL_FROM: "Example Apps" }]) {
            const wrangler = listing(DATABASES);
            expect(() => resolveTarget(wrangler, "production", env)).toThrow(
                /PKG_SERVER_EMAIL_FROM/,
            );
            expect(wrangler.calls).toEqual([]);
        }
    });

    it("binds the remote database by id, the bucket by name and email to the sender", () => {
        const config = recoveryWorkerConfig(
            {
                environment: "production",
                database: { name: "pkg-server", id: "abc" },
                bucket: "pkg-server",
                senderAddress: "pkg@example.com",
            },
            { compatibility_date: "2026-11-01", compatibility_flags: ["nodejs_compat"] },
        );
        expect(config).toMatchObject({
            compatibility_date: "2026-11-01",
            d1_databases: [
                { binding: "D1", database_name: "pkg-server", database_id: "abc", remote: true },
            ],
            r2_buckets: [{ binding: "R2", bucket_name: "pkg-server", remote: true }],
            send_email: [
                { name: "EMAIL", allowed_sender_addresses: ["pkg@example.com"], remote: true },
            ],
        });
    });

    it("passes only the recovery command's own arguments on", () => {
        expect(parseRecoveryArguments(["--email", "a@example.test", "--dry-run"])).toEqual({
            environment: "production",
            command: ["--email", "a@example.test", "--dry-run"],
        });
        expect(parseRecoveryArguments(["--environment", "preview"])).toEqual({
            environment: "preview",
            command: [],
        });
        expect(parseRecoveryArguments(["--environment", "staging"])).toHaveProperty("error");
        expect(parseRecoveryArguments(["../../apps/web/wrangler.jsonc"])).toHaveProperty("error");
    });
});

// Each run starts Node and loads Wrangler, which takes several seconds on a shared CI runner.
describe("node tools/recover-account.ts", { timeout: 60_000 }, () => {
    const tool = join(dirname(fileURLToPath(import.meta.url)), "recover-account.ts");

    for (const argv of [["--environment", "staging"], ["--unknown"], ["--email"]]) {
        it(`prints usage and exits 2 for ${argv.join(" ")}`, () => {
            const result = spawnSync(process.execPath, [tool, ...argv], {
                encoding: "utf8",
                env: {},
            });
            expect(result.status).toBe(2);
            expect(result.stderr).toContain("Usage: node tools/recover-account.ts");
            expect(result.stdout).toBe("");
        });
    }
});
