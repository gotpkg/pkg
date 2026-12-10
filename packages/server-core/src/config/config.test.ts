import { describe, expect, it } from "vitest";

import { ConfigError, defaultLimits, parseServerConfig } from "./config";

const workers = {
    PKG_SERVER_ORIGIN: "https://server.example.com",
    PKG_SERVER_PKG_TEAM_ID: "ABCDE12345",
    PKG_SERVER_AUTH_SECRET: "a".repeat(32),
    PKG_SERVER_ADMIN_EMAIL: "  Admin@Example.com ",
    PKG_SERVER_EMAIL_FROM: "Example Server <pkg@example.com>",
};

const node = { ...workers, PKG_SERVER_RESEND_API_KEY: "re_test", PKG_SERVER_DATA_DIR: "/data" };

function issuesOf(run: () => unknown): string[] {
    try {
        run();
    } catch (error) {
        if (error instanceof ConfigError) return error.issues.map(issue => issue.variable);
        throw error;
    }
    throw new Error("expected a ConfigError");
}

describe("parseServerConfig", () => {
    it("splits public from private values and applies defaults", () => {
        const config = parseServerConfig(workers, "workers");
        expect(config.public).toEqual({
            origin: "https://server.example.com",
            pkgApp: { teamId: "ABCDE12345", bundleId: "dev.gotpkg.pkg" },
            storage: "r2",
            protocolVersions: [1],
            updateProtocolVersions: [1],
            deviceLimit: 5,
        });
        expect(config.private.adminEmail).toBe("admin@example.com");
        expect(config.private.apns).toBeNull();
        expect(config.private.appStoreConnect).toBeNull();
        expect(config.private.profileSigning).toBeNull();
        expect(config.private.s3).toBeNull();
        expect(config.node).toBeNull();
        expect(config.limits).toEqual(defaultLimits);
    });

    it("canonicalizes the origin and refuses paths, queries and plain http", () => {
        expect(
            parseServerConfig(
                { ...workers, PKG_SERVER_ORIGIN: "https://Server.Example.com/" },
                "workers",
            ).public.origin,
        ).toBe("https://server.example.com");
        for (const origin of [
            "http://server.example.com",
            "https://server.example.com/api",
            "https://server.example.com?x=1",
            "https://user@server.example.com",
            "ftp://server.example.com",
            "server.example.com",
        ]) {
            expect(
                issuesOf(() =>
                    parseServerConfig({ ...workers, PKG_SERVER_ORIGIN: origin }, "workers"),
                ),
            ).toEqual(["PKG_SERVER_ORIGIN"]);
        }
    });

    it("allows http only for local development hosts", () => {
        for (const origin of [
            "http://localhost:5173",
            "http://127.0.0.1:8787",
            "http://[::1]:3000",
        ]) {
            expect(
                parseServerConfig({ ...workers, PKG_SERVER_ORIGIN: origin }, "workers").public
                    .origin,
            ).toBe(origin);
        }
    });

    it("sends from PKG_SERVER_EMAIL_FROM on Workers, which never reads a Resend key", () => {
        expect(parseServerConfig(workers, "workers").private.email).toEqual({
            from: "Example Server <pkg@example.com>",
            resendApiKey: null,
        });
        expect(
            parseServerConfig({ ...workers, PKG_SERVER_RESEND_API_KEY: "re_ignored" }, "workers")
                .private.email?.resendApiKey,
        ).toBeNull();
        expect(
            issuesOf(() => parseServerConfig({ ...workers, PKG_SERVER_EMAIL_FROM: "" }, "workers")),
        ).toEqual(["PKG_SERVER_EMAIL_FROM"]);
    });

    it("sends through Resend on Node, which needs its key with the sender", () => {
        expect(parseServerConfig(node, "node").private.email).toEqual({
            from: "Example Server <pkg@example.com>",
            resendApiKey: "re_test",
        });
        expect(
            issuesOf(() => parseServerConfig({ ...node, PKG_SERVER_RESEND_API_KEY: "" }, "node")),
        ).toEqual(["PKG_SERVER_RESEND_API_KEY"]);
        expect(
            issuesOf(() => parseServerConfig({ ...node, PKG_SERVER_EMAIL_FROM: "" }, "node")),
        ).toEqual(["PKG_SERVER_EMAIL_FROM"]);
    });

    it("lets local development run without email delivery, but nothing else", () => {
        const local = { PKG_SERVER_ORIGIN: "http://localhost:5173", PKG_SERVER_EMAIL_FROM: "" };
        expect(parseServerConfig({ ...workers, ...local }, "workers").private.email).toBeNull();
        expect(
            parseServerConfig({ ...node, ...local, PKG_SERVER_RESEND_API_KEY: undefined }, "node")
                .private.email,
        ).toBeNull();
        expect(issuesOf(() => parseServerConfig({ ...node, ...local }, "node"))).toEqual([
            "PKG_SERVER_EMAIL_FROM",
        ]);
    });

    it("reports every problem at once, naming each variable", () => {
        const error = (() => {
            try {
                parseServerConfig({ PKG_SERVER_AUTH_SECRET: "short" }, "workers");
            } catch (caught) {
                return caught;
            }
        })();
        expect(error).toBeInstanceOf(ConfigError);
        const issues = (error as ConfigError).issues.map(issue => issue.variable);
        expect(issues).toEqual(
            expect.arrayContaining([
                "PKG_SERVER_ORIGIN",
                "PKG_SERVER_PKG_TEAM_ID",
                "PKG_SERVER_AUTH_SECRET",
                "PKG_SERVER_ADMIN_EMAIL",
            ]),
        );
        expect((error as ConfigError).message).toContain("PKG_SERVER_AUTH_SECRET");
        expect((error as ConfigError).message).not.toContain("short");
    });

    it("requires APNs settings together, for the pkg app's own team", () => {
        const apns = {
            PKG_SERVER_APNS_KEY_ID: "KEY1234567",
            PKG_SERVER_APNS_TEAM_ID: "ABCDE12345",
            PKG_SERVER_APNS_PRIVATE_KEY:
                "-----BEGIN PRIVATE KEY-----\\nabc\\n-----END PRIVATE KEY-----",
        };
        const config = parseServerConfig({ ...workers, ...apns }, "workers");
        expect(config.private.apns?.privateKey).toBe(
            "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----",
        );
        expect(
            issuesOf(() =>
                parseServerConfig({ ...workers, ...apns, PKG_SERVER_APNS_KEY_ID: "" }, "workers"),
            ),
        ).toEqual(["PKG_SERVER_APNS_KEY_ID"]);
        expect(
            issuesOf(() =>
                parseServerConfig(
                    { ...workers, ...apns, PKG_SERVER_APNS_TEAM_ID: "ZZZZZ99999" },
                    "workers",
                ),
            ),
        ).toEqual(["PKG_SERVER_APNS_TEAM_ID"]);
    });

    it("reads an App Store Connect key whose three settings come together", () => {
        const key = {
            PKG_SERVER_APP_STORE_CONNECT_ISSUER_ID: "57246542-96fe-1a63-e053-0824d011072a",
            PKG_SERVER_APP_STORE_CONNECT_KEY_ID: "2X9R4HXF34",
            PKG_SERVER_APP_STORE_CONNECT_PRIVATE_KEY:
                "-----BEGIN PRIVATE KEY-----\\nabc\\n-----END PRIVATE KEY-----",
        };
        expect(
            parseServerConfig({ ...workers, ...key }, "workers").private.appStoreConnect,
        ).toEqual({
            issuerId: "57246542-96fe-1a63-e053-0824d011072a",
            keyId: "2X9R4HXF34",
            privateKey: "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----",
        });
        expect(
            issuesOf(() =>
                parseServerConfig(
                    { ...workers, ...key, PKG_SERVER_APP_STORE_CONNECT_KEY_ID: "" },
                    "workers",
                ),
            ),
        ).toEqual(["PKG_SERVER_APP_STORE_CONNECT_KEY_ID"]);
        expect(
            issuesOf(() =>
                parseServerConfig(
                    { ...workers, ...key, PKG_SERVER_APP_STORE_CONNECT_PRIVATE_KEY: "not a key" },
                    "workers",
                ),
            ),
        ).toEqual(["PKG_SERVER_APP_STORE_CONNECT_PRIVATE_KEY"]);
    });

    it("reads a profile-signing certificate and key only together", () => {
        const signing = {
            PKG_SERVER_PROFILE_SIGNING_CERTIFICATE:
                "-----BEGIN CERTIFICATE-----\\nabc\\n-----END CERTIFICATE-----",
            PKG_SERVER_PROFILE_SIGNING_KEY:
                "-----BEGIN PRIVATE KEY-----\\ndef\\n-----END PRIVATE KEY-----",
        };
        expect(parseServerConfig({ ...node, ...signing }, "node").private.profileSigning).toEqual({
            certificateChain: "-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----",
            privateKey: "-----BEGIN PRIVATE KEY-----\ndef\n-----END PRIVATE KEY-----",
        });
        expect(
            issuesOf(() =>
                parseServerConfig(
                    {
                        ...node,
                        PKG_SERVER_PROFILE_SIGNING_KEY: signing.PKG_SERVER_PROFILE_SIGNING_KEY,
                    },
                    "node",
                ),
            ),
        ).toEqual(["PKG_SERVER_PROFILE_SIGNING_CERTIFICATE"]);
    });

    it("takes a device limit from 1 to 100", () => {
        expect(
            parseServerConfig({ ...workers, PKG_SERVER_DEVICE_LIMIT: "12" }, "workers").public
                .deviceLimit,
        ).toBe(12);
        for (const limit of ["0", "101", "2.5", "five"]) {
            expect(
                issuesOf(() =>
                    parseServerConfig({ ...workers, PKG_SERVER_DEVICE_LIMIT: limit }, "workers"),
                ),
            ).toEqual(["PKG_SERVER_DEVICE_LIMIT"]);
        }
    });

    it("accepts only R2 on Workers and filesystem or S3 on Node", () => {
        expect(
            issuesOf(() => parseServerConfig({ ...workers, PKG_SERVER_STORAGE: "s3" }, "workers")),
        ).toEqual(["PKG_SERVER_STORAGE"]);
        expect(
            issuesOf(() => parseServerConfig({ ...node, PKG_SERVER_STORAGE: "r2" }, "node")),
        ).toEqual(["PKG_SERVER_STORAGE"]);
        expect(parseServerConfig(node, "node").public.storage).toBe("filesystem");
    });

    it("requires every S3 setting when S3 storage is selected", () => {
        const s3 = {
            PKG_SERVER_STORAGE: "s3",
            PKG_SERVER_S3_ENDPOINT: "https://s3.example.com",
            PKG_SERVER_S3_BUCKET: "artifacts",
            PKG_SERVER_S3_REGION: "auto",
            PKG_SERVER_S3_ACCESS_KEY_ID: "id",
            PKG_SERVER_S3_SECRET_ACCESS_KEY: "secret",
        };
        expect(parseServerConfig({ ...node, ...s3 }, "node").private.s3).toEqual({
            endpoint: "https://s3.example.com",
            bucket: "artifacts",
            region: "auto",
            accessKeyId: "id",
            secretAccessKey: "secret",
        });
        expect(
            issuesOf(() => parseServerConfig({ ...node, ...s3, PKG_SERVER_S3_BUCKET: "" }, "node")),
        ).toEqual(["PKG_SERVER_S3_BUCKET"]);
    });

    it("reads the Node harness's own settings", () => {
        const config = parseServerConfig(
            { ...node, PORT: "8080", PKG_SERVER_TRUSTED_PROXIES: "10.0.0.1, 172.16.0.0/12,::1" },
            "node",
        );
        expect(config.node).toEqual({
            dataDir: "/data",
            port: 8080,
            trustedProxies: ["10.0.0.1", "172.16.0.0/12", "::1"],
        });
        expect(parseServerConfig(node, "node").node).toEqual({
            dataDir: "/data",
            port: 3000,
            trustedProxies: [],
        });
        expect(
            issuesOf(() => parseServerConfig({ ...node, PKG_SERVER_DATA_DIR: undefined }, "node")),
        ).toEqual(["PKG_SERVER_DATA_DIR"]);
        expect(
            issuesOf(() =>
                parseServerConfig({ ...node, PKG_SERVER_TRUSTED_PROXIES: "proxy" }, "node"),
            ),
        ).toEqual(["PKG_SERVER_TRUSTED_PROXIES"]);
    });

    it("takes lower limits from the harness, never from the environment", () => {
        const config = parseServerConfig(workers, "workers", { uploadPartBytes: 8 });
        expect(config.limits.uploadPartBytes).toBe(8);
        expect(config.limits.ipaMaxBytes).toBe(defaultLimits.ipaMaxBytes);
    });
});
