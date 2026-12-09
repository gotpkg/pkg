import { generateKeyPairSync, type KeyObject, verify } from "node:crypto";

import type { PushDelivery, PushDeliveryResult, PushPayload } from "@gotpkg/server-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApnsSender } from "./sender";
import { type ApnsTestServer, startApnsTestServer } from "./test-server";
import type { ApnsSender } from "./types";

const TOPIC = "dev.gotpkg.pkg";
const DEVICE_TOKEN = "a".repeat(64);
const MINUTE = 60_000;

const keys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const credentials = {
    keyId: "KEY1234567",
    teamId: "TEAM123456",
    privateKey: keys.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
};

const payload: PushPayload = {
    aps: { alert: { title: "New build available", body: "Open pkg to see it." }, sound: "default" },
    pkg: { origin: "https://server.example", app: "app_01", artifact: "art_02" },
};

let development: ApnsTestServer;
let production: ApnsTestServer;
let sender: ApnsSender;
let clock: number;

beforeEach(async () => {
    development = await startApnsTestServer();
    production = await startApnsTestServer();
    clock = Date.UTC(2026, 11, 8, 12);
    sender = createApnsSender({
        credentials,
        topic: TOPIC,
        endpoints: { development: development.origin, production: production.origin },
        now: () => clock,
        // Real sockets: the timeout case waits this long for a server that never answers.
        requestTimeoutMs: 200,
    });
});

afterEach(async () => {
    await sender.close();
    await development.close();
    await production.close();
});

function delivery(overrides: Partial<PushDelivery> = {}): PushDelivery {
    return {
        id: "delivery-1",
        token: DEVICE_TOKEN,
        environment: "production",
        topic: TOPIC,
        payload,
        ...overrides,
    };
}

async function sendOne(overrides: Partial<PushDelivery> = {}): Promise<PushDeliveryResult> {
    const [result] = await sender.send([delivery(overrides)]);
    if (result === undefined) throw new Error("The sender reported no result.");
    return result;
}

function bearerOf(server: ApnsTestServer, index: number): string {
    const authorization = String(server.notifications[index]?.headers.authorization);
    return authorization.replace(/^bearer /, "");
}

function decodeJwt(jwt: string, publicKey: KeyObject) {
    const [header, claims, signature] = jwt.split(".") as [string, string, string];
    const signed = verify(
        "sha256",
        Buffer.from(`${header}.${claims}`),
        { key: publicKey, dsaEncoding: "ieee-p1363" },
        Buffer.from(signature, "base64url"),
    );
    return {
        signed,
        header: JSON.parse(Buffer.from(header, "base64url").toString()),
        claims: JSON.parse(Buffer.from(claims, "base64url").toString()),
    };
}

describe("createApnsSender", () => {
    it("posts the alert to the device with an ES256 provider token", async () => {
        expect(await sendOne()).toEqual({ id: "delivery-1", outcome: "accepted" });

        const [sent] = production.notifications;
        expect(sent?.path).toBe(`/3/device/${DEVICE_TOKEN}`);
        expect(sent?.headers[":method"]).toBe("POST");
        expect(sent?.headers["apns-topic"]).toBe(TOPIC);
        expect(sent?.headers["apns-push-type"]).toBe("alert");
        expect(sent?.headers["apns-priority"]).toBe("10");
        expect(sent?.headers["apns-collapse-id"]).toBe("app_01");
        expect(Number(sent?.headers["apns-expiration"])).toBeGreaterThan(clock / 1000);
        expect(JSON.parse(sent?.body ?? "")).toEqual(payload);

        const jwt = decodeJwt(bearerOf(production, 0), keys.publicKey);
        expect(jwt.signed).toBe(true);
        expect(jwt.header).toEqual({ alg: "ES256", kid: credentials.keyId });
        expect(jwt.claims).toEqual({ iss: credentials.teamId, iat: clock / 1000 });
    });

    it("reports one result per delivery of a batch", async () => {
        production.script({ status: 410, reason: "Unregistered" });
        const results = await sender.send([
            delivery({ id: "first" }),
            delivery({ id: "second", environment: "development" }),
        ]);

        expect(results).toEqual(
            expect.arrayContaining([
                { id: "first", outcome: "token-invalid", reason: "Unregistered" },
                { id: "second", outcome: "accepted" },
            ]),
        );
        expect(results).toHaveLength(2);
    });

    it("never sends a development token to the production endpoint or the reverse", async () => {
        await sendOne({ environment: "development" });
        await sendOne({ environment: "production" });
        await sendOne({ environment: "development" });

        expect(development.notifications).toHaveLength(2);
        expect(production.notifications).toHaveLength(1);
    });

    it("reuses one connection per environment", async () => {
        await sender.send([delivery(), delivery()]);
        await sendOne();
        await sendOne({ environment: "development" });

        expect(production.connectionCount()).toBe(1);
        expect(development.connectionCount()).toBe(1);
    });

    it("reconnects after APNs retires a connection with GOAWAY", async () => {
        production.script({ status: 200, goAway: true });
        await sendOne();

        expect(await sendOne()).toMatchObject({ outcome: "accepted" });
        expect(production.connectionCount()).toBe(2);
    });

    it("reuses the provider token inside Apple's window and rotates it before an hour", async () => {
        await sendOne();
        clock += 19 * MINUTE;
        await sendOne();
        clock += 40 * MINUTE;
        await sendOne();

        const issued = [0, 1, 2].map(i => decodeJwt(bearerOf(production, i), keys.publicKey));
        expect(issued[1]?.claims.iat).toBe(issued[0]?.claims.iat);
        expect(issued[2]?.claims.iat).toBe(clock / 1000);
    });

    it("issues a fresh provider token after APNs reports the current one expired", async () => {
        production.script({ status: 403, reason: "ExpiredProviderToken" });
        expect(await sendOne()).toEqual({
            id: "delivery-1",
            outcome: "retryable",
            reason: "ExpiredProviderToken",
        });
        clock += 1000;
        await sendOne();

        expect(bearerOf(production, 1)).not.toBe(bearerOf(production, 0));
    });

    it.each([
        [{ status: 410, reason: "Unregistered" }, "token-invalid"],
        [{ status: 429, reason: "TooManyRequests" }, "retryable"],
        [{ status: 403, reason: "InvalidProviderToken" }, "permanent"],
    ] as const)("classifies APNs's answer %o as %s", async (reply, outcome) => {
        production.script(reply);
        expect(await sendOne()).toEqual({ id: "delivery-1", outcome, reason: reply.reason });
    });

    it("refuses any topic but the configured pkg app without contacting APNs", async () => {
        expect(await sendOne({ topic: "com.example.other" })).toEqual({
            id: "delivery-1",
            outcome: "permanent",
            reason: "TopicNotAllowed",
        });
        expect(production.notifications).toHaveLength(0);
    });

    it.each(["", "zz", "../../3/device/x", "ab cd"])(
        "refuses the malformed device token %j without contacting APNs",
        async token => {
            expect(await sendOne({ token })).toEqual({
                id: "delivery-1",
                outcome: "token-invalid",
                reason: "BadDeviceToken",
            });
            expect(production.notifications).toHaveLength(0);
        },
    );

    it("retries later when APNs does not answer in time", async () => {
        production.script({ status: 200, hang: true });
        expect(await sendOne()).toEqual({
            id: "delivery-1",
            outcome: "retryable",
            reason: "Timeout",
        });
    });

    it("retries later when APNs cannot be reached", async () => {
        await production.close();
        const result = await sendOne();

        expect(result.outcome).toBe("retryable");
        expect(result).toMatchObject({ reason: expect.stringMatching(/^ConnectionError/) });
    });
});

describe("createApnsSender configuration", () => {
    it("refuses a signing key that is not an APNs P-256 key", () => {
        const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
        const privateKey = rsa.privateKey.export({ format: "pem", type: "pkcs8" }).toString();

        expect(() =>
            createApnsSender({ credentials: { ...credentials, privateKey }, topic: TOPIC }),
        ).toThrow(/P-256/);
    });
});
