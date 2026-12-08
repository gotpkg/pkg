import { describe, expect, it } from "vitest";

import { ConfigError, defaultLimits, parseStoreConfig } from "./config";

const workers = {
    STORE_ORIGIN: "https://store.example.com",
    STORE_NAME: "Example Store",
    STORE_PKG_TEAM_ID: "ABCDE12345",
    STORE_AUTH_SECRET: "a".repeat(32),
    STORE_ADMIN_EMAIL: "  Admin@Example.com ",
    STORE_EMAIL_FROM: "Example Store <store@example.com>",
};

const node = { ...workers, STORE_RESEND_API_KEY: "re_test", STORE_DATA_DIR: "/data" };

function issuesOf(run: () => unknown): string[] {
    try {
        run();
    } catch (error) {
        if (error instanceof ConfigError) return error.issues.map(issue => issue.variable);
        throw error;
    }
    throw new Error("expected a ConfigError");
}

describe("parseStoreConfig", () => {
    it("splits public from private values and applies defaults", () => {
        const config = parseStoreConfig(workers, "workers");
        expect(config.public).toEqual({
            origin: "https://store.example.com",
            name: "Example Store",
            pkgApp: { teamId: "ABCDE12345", bundleId: "dev.gotpkg.store" },
            storage: "r2",
            protocolVersions: [1],
            updateProtocolVersions: [1],
        });
        expect(config.private.adminEmail).toBe("admin@example.com");
        expect(config.private.apns).toBeNull();
        expect(config.private.s3).toBeNull();
        expect(config.node).toBeNull();
        expect(config.limits).toEqual(defaultLimits);
    });

    it("canonicalizes the origin and refuses paths, queries and plain http", () => {
        expect(
            parseStoreConfig({ ...workers, STORE_ORIGIN: "https://Store.Example.com/" }, "workers")
                .public.origin,
        ).toBe("https://store.example.com");
        for (const origin of [
            "http://store.example.com",
            "https://store.example.com/api",
            "https://store.example.com?x=1",
            "https://user@store.example.com",
            "ftp://store.example.com",
            "store.example.com",
        ]) {
            expect(
                issuesOf(() => parseStoreConfig({ ...workers, STORE_ORIGIN: origin }, "workers")),
            ).toEqual(["STORE_ORIGIN"]);
        }
    });

    it("allows http only for local development hosts", () => {
        for (const origin of [
            "http://localhost:5173",
            "http://127.0.0.1:8787",
            "http://[::1]:3000",
        ]) {
            expect(
                parseStoreConfig({ ...workers, STORE_ORIGIN: origin }, "workers").public.origin,
            ).toBe(origin);
        }
    });

    it("sends from STORE_EMAIL_FROM on Workers, which never reads a Resend key", () => {
        expect(parseStoreConfig(workers, "workers").private.email).toEqual({
            from: "Example Store <store@example.com>",
            resendApiKey: null,
        });
        expect(
            parseStoreConfig({ ...workers, STORE_RESEND_API_KEY: "re_ignored" }, "workers").private
                .email?.resendApiKey,
        ).toBeNull();
        expect(
            issuesOf(() => parseStoreConfig({ ...workers, STORE_EMAIL_FROM: "" }, "workers")),
        ).toEqual(["STORE_EMAIL_FROM"]);
    });

    it("sends through Resend on Node, which needs its key with the sender", () => {
        expect(parseStoreConfig(node, "node").private.email).toEqual({
            from: "Example Store <store@example.com>",
            resendApiKey: "re_test",
        });
        expect(
            issuesOf(() => parseStoreConfig({ ...node, STORE_RESEND_API_KEY: "" }, "node")),
        ).toEqual(["STORE_RESEND_API_KEY"]);
        expect(issuesOf(() => parseStoreConfig({ ...node, STORE_EMAIL_FROM: "" }, "node"))).toEqual(
            ["STORE_EMAIL_FROM"],
        );
    });

    it("lets local development run without email delivery, but nothing else", () => {
        const local = { STORE_ORIGIN: "http://localhost:5173", STORE_EMAIL_FROM: "" };
        expect(parseStoreConfig({ ...workers, ...local }, "workers").private.email).toBeNull();
        expect(
            parseStoreConfig({ ...node, ...local, STORE_RESEND_API_KEY: undefined }, "node").private
                .email,
        ).toBeNull();
        expect(issuesOf(() => parseStoreConfig({ ...node, ...local }, "node"))).toEqual([
            "STORE_EMAIL_FROM",
        ]);
    });

    it("reports every problem at once, naming each variable", () => {
        const error = (() => {
            try {
                parseStoreConfig({ STORE_AUTH_SECRET: "short" }, "workers");
            } catch (caught) {
                return caught;
            }
        })();
        expect(error).toBeInstanceOf(ConfigError);
        const issues = (error as ConfigError).issues.map(issue => issue.variable);
        expect(issues).toEqual(
            expect.arrayContaining([
                "STORE_ORIGIN",
                "STORE_NAME",
                "STORE_PKG_TEAM_ID",
                "STORE_AUTH_SECRET",
                "STORE_ADMIN_EMAIL",
            ]),
        );
        expect((error as ConfigError).message).toContain("STORE_AUTH_SECRET");
        expect((error as ConfigError).message).not.toContain("short");
    });

    it("requires APNs settings together, for the pkg app's own team", () => {
        const apns = {
            STORE_APNS_KEY_ID: "KEY1234567",
            STORE_APNS_TEAM_ID: "ABCDE12345",
            STORE_APNS_PRIVATE_KEY: "-----BEGIN PRIVATE KEY-----\\nabc\\n-----END PRIVATE KEY-----",
        };
        const config = parseStoreConfig({ ...workers, ...apns }, "workers");
        expect(config.private.apns?.privateKey).toBe(
            "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----",
        );
        expect(
            issuesOf(() =>
                parseStoreConfig({ ...workers, ...apns, STORE_APNS_KEY_ID: "" }, "workers"),
            ),
        ).toEqual(["STORE_APNS_KEY_ID"]);
        expect(
            issuesOf(() =>
                parseStoreConfig(
                    { ...workers, ...apns, STORE_APNS_TEAM_ID: "ZZZZZ99999" },
                    "workers",
                ),
            ),
        ).toEqual(["STORE_APNS_TEAM_ID"]);
    });

    it("accepts only R2 on Workers and filesystem or S3 on Node", () => {
        expect(
            issuesOf(() => parseStoreConfig({ ...workers, STORE_STORAGE: "s3" }, "workers")),
        ).toEqual(["STORE_STORAGE"]);
        expect(issuesOf(() => parseStoreConfig({ ...node, STORE_STORAGE: "r2" }, "node"))).toEqual([
            "STORE_STORAGE",
        ]);
        expect(parseStoreConfig(node, "node").public.storage).toBe("filesystem");
    });

    it("requires every S3 setting when S3 storage is selected", () => {
        const s3 = {
            STORE_STORAGE: "s3",
            STORE_S3_ENDPOINT: "https://s3.example.com",
            STORE_S3_BUCKET: "artifacts",
            STORE_S3_REGION: "auto",
            STORE_S3_ACCESS_KEY_ID: "id",
            STORE_S3_SECRET_ACCESS_KEY: "secret",
        };
        expect(parseStoreConfig({ ...node, ...s3 }, "node").private.s3).toEqual({
            endpoint: "https://s3.example.com",
            bucket: "artifacts",
            region: "auto",
            accessKeyId: "id",
            secretAccessKey: "secret",
        });
        expect(
            issuesOf(() => parseStoreConfig({ ...node, ...s3, STORE_S3_BUCKET: "" }, "node")),
        ).toEqual(["STORE_S3_BUCKET"]);
    });

    it("reads the Node harness's own settings", () => {
        const config = parseStoreConfig(
            { ...node, PORT: "8080", STORE_TRUSTED_PROXIES: "10.0.0.1, 172.16.0.0/12,::1" },
            "node",
        );
        expect(config.node).toEqual({
            dataDir: "/data",
            port: 8080,
            trustedProxies: ["10.0.0.1", "172.16.0.0/12", "::1"],
        });
        expect(parseStoreConfig(node, "node").node).toEqual({
            dataDir: "/data",
            port: 3000,
            trustedProxies: [],
        });
        expect(
            issuesOf(() => parseStoreConfig({ ...node, STORE_DATA_DIR: undefined }, "node")),
        ).toEqual(["STORE_DATA_DIR"]);
        expect(
            issuesOf(() => parseStoreConfig({ ...node, STORE_TRUSTED_PROXIES: "proxy" }, "node")),
        ).toEqual(["STORE_TRUSTED_PROXIES"]);
    });

    it("takes lower limits from the harness, never from the environment", () => {
        const config = parseStoreConfig(workers, "workers", { uploadPartBytes: 8 });
        expect(config.limits.uploadPartBytes).toBe(8);
        expect(config.limits.ipaMaxBytes).toBe(defaultLimits.ipaMaxBytes);
    });
});
