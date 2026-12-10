import { AppleDeveloperError } from "@gotpkg/server-core";
import { beforeAll, describe, expect, it } from "vitest";

import { decodeToken, generateTestKey, type TestKey } from "./testing";
import { appStoreConnectToken } from "./token";

const ISSUER = "57246542-96fe-1a63-e053-0824d011072a";
const KEY_ID = "2X9R4HXF34";
const issuedAt = new Date("2026-12-09T12:00:00Z");

let key: TestKey;

beforeAll(async () => {
    key = await generateTestKey();
});

const signer = (now: () => Date, privateKey = key.pem) =>
    appStoreConnectToken({ issuerId: ISSUER, keyId: KEY_ID, privateKey }, now);

describe("appStoreConnectToken", () => {
    it("signs an ES256 token for App Store Connect, valid at most 20 minutes, that the key's public half verifies", async () => {
        const token = await signer(() => issuedAt)();

        const { header, claims, verified } = await decodeToken(token, key.keys.publicKey);
        expect(header).toEqual({ alg: "ES256", kid: KEY_ID, typ: "JWT" });
        const seconds = issuedAt.getTime() / 1000;
        expect(claims).toMatchObject({ iss: ISSUER, iat: seconds, aud: "appstoreconnect-v1" });
        expect(claims.exp).toBeGreaterThan(seconds);
        expect(claims.exp).toBeLessThanOrEqual(seconds + 20 * 60);
        expect(verified).toBe(true);
    });

    it("reuses its token and signs a fresh one before the old one expires", async () => {
        let now = issuedAt;
        const token = signer(() => now);

        const first = await token();
        now = new Date(issuedAt.getTime() + 60_000);
        const second = await token();
        const { claims: firstClaims } = await decodeToken(first, key.keys.publicKey);
        now = new Date((firstClaims.exp as number) * 1000 - 1000);
        const renewed = await token();

        expect(second).toBe(first);
        expect(renewed).not.toBe(first);
        const { claims } = await decodeToken(renewed, key.keys.publicKey);
        expect(claims.iat).toBe(Math.floor(now.getTime() / 1000));
    });

    it("refuses a key that is not a P-256 private key, without revealing it", async () => {
        const pem = "-----BEGIN PRIVATE KEY-----\nbm90IGEga2V5\n-----END PRIVATE KEY-----";

        const failure = await signer(() => issuedAt, pem)().catch((error: unknown) => error);

        expect(failure).toBeInstanceOf(AppleDeveloperError);
        expect(failure).toMatchObject({ kind: "permanent" });
        expect((failure as Error).message).not.toContain("bm90IGEga2V5");
    });
});
