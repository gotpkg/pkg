import { describe, expect, it } from "vitest";

import { parseContainerConfig } from "./container-config";

const pem = "-----BEGIN PRIVATE KEY-----\nMIGT\n-----END PRIVATE KEY-----";

const valid = {
    PKG_SERVER_APNS_KEY_ID: "KEY1234567",
    PKG_SERVER_APNS_TEAM_ID: "TEAM123456",
    PKG_SERVER_APNS_PRIVATE_KEY: pem,
    PKG_SERVER_PKG_BUNDLE_ID: "com.example.pkg",
    PKG_SERVER_APNS_SENDER_SECRET: "x".repeat(32),
};

describe("parseContainerConfig", () => {
    it("reads the sender's configuration, listening on 8080 unless PORT says otherwise", () => {
        expect(parseContainerConfig(valid)).toEqual({
            credentials: { keyId: "KEY1234567", teamId: "TEAM123456", privateKey: pem },
            topic: "com.example.pkg",
            secret: "x".repeat(32),
            port: 8080,
        });
        expect(parseContainerConfig({ ...valid, PORT: "9000" }).port).toBe(9000);
    });

    it("restores a PEM whose newlines arrived escaped", () => {
        const escaped = pem.replaceAll("\n", "\\n");
        const config = parseContainerConfig({ ...valid, PKG_SERVER_APNS_PRIVATE_KEY: escaped });

        expect(config.credentials.privateKey).toBe(pem);
    });

    it("names every problem without echoing secret values", () => {
        const attempt = () =>
            parseContainerConfig({
                PKG_SERVER_APNS_PRIVATE_KEY: "not-a-key-secret-value",
                PKG_SERVER_APNS_SENDER_SECRET: "short-secret-value",
                PORT: "0",
            });

        expect(attempt).toThrow(/PKG_SERVER_APNS_KEY_ID/);
        expect(attempt).toThrow(/PKG_SERVER_APNS_TEAM_ID/);
        expect(attempt).toThrow(/PKG_SERVER_APNS_PRIVATE_KEY/);
        expect(attempt).toThrow(/PKG_SERVER_PKG_BUNDLE_ID/);
        expect(attempt).toThrow(/PKG_SERVER_APNS_SENDER_SECRET/);
        expect(attempt).toThrow(/PORT/);
        expect(attempt).not.toThrow(/secret-value/);
    });
});
