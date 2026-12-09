import type { PushDelivery, PushDeliveryResult, PushEnvironment } from "@gotpkg/server-core";

import { createProviderToken, type ProviderToken } from "./provider-token";
import { postNotification } from "./request";
import { createSessionPool, type SessionPool } from "./sessions";
import type { ApnsCredentials, ApnsSender, ApnsVerdict } from "./types";

/** Apple's endpoints. Development tokens only ever reach the sandbox, production ones production. */
export const APNS_ENDPOINTS: Record<PushEnvironment, string> = {
    development: "https://api.sandbox.push.apple.com",
    production: "https://api.push.apple.com",
};

// Device tokens are hex; their length is Apple's to change, so only the alphabet is fixed.
const DEVICE_TOKEN = /^(?:[0-9a-f]{2}){16,128}$/i;
const ALERT_LIFETIME_SECONDS = 24 * 60 * 60;

export interface ApnsSenderOptions {
    credentials: ApnsCredentials;
    /** The pkg app's bundle ID (`PKG_SERVER_PKG_BUNDLE_ID`): the only topic this sender uses. */
    topic: string;
    endpoints?: Record<PushEnvironment, string>;
    now?: () => number;
    requestTimeoutMs?: number;
}

interface Transport {
    topic: string;
    providerToken: ProviderToken;
    sessions: SessionPool;
    now: () => number;
    requestTimeoutMs: number;
}

/**
 * Sends server-core's new-build alerts to pkg installations over HTTP/2 with token-based
 * authentication, reusing one connection per environment. Throws at creation when the signing key
 * is unusable.
 */
export function createApnsSender({
    credentials,
    topic,
    endpoints = APNS_ENDPOINTS,
    now = Date.now,
    requestTimeoutMs = 10_000,
}: ApnsSenderOptions): ApnsSender {
    const transport: Transport = {
        topic,
        providerToken: createProviderToken(credentials, now),
        sessions: createSessionPool(endpoints),
        now,
        requestTimeoutMs,
    };
    return {
        send: deliveries => Promise.all(deliveries.map(delivery => deliver(transport, delivery))),
        close: () => transport.sessions.close(),
    };
}

async function deliver(transport: Transport, delivery: PushDelivery): Promise<PushDeliveryResult> {
    return { id: delivery.id, ...(await verdictFor(transport, delivery)) };
}

async function verdictFor(transport: Transport, delivery: PushDelivery): Promise<ApnsVerdict> {
    if (delivery.topic !== transport.topic)
        return { outcome: "permanent", reason: "TopicNotAllowed" };
    if (!DEVICE_TOKEN.test(delivery.token))
        return { outcome: "token-invalid", reason: "BadDeviceToken" };

    const token = transport.providerToken.current();
    const verdict = await postNotification(transport.sessions.get(delivery.environment), {
        deviceToken: delivery.token,
        headers: notificationHeaders(delivery, token, transport.now()),
        payload: JSON.stringify(delivery.payload),
        timeoutMs: transport.requestTimeoutMs,
    });
    if (verdict.outcome === "retryable" && verdict.reason === "ExpiredProviderToken") {
        transport.providerToken.expire(token);
    }
    return verdict;
}

function notificationHeaders(delivery: PushDelivery, providerToken: string, time: number) {
    return {
        authorization: `bearer ${providerToken}`,
        "apns-topic": delivery.topic,
        "apns-push-type": "alert",
        "apns-priority": "10",
        "apns-expiration": String(Math.floor(time / 1000) + ALERT_LIFETIME_SECONDS),
        // A newer build of the same app replaces an undelivered or unread older alert.
        "apns-collapse-id": delivery.payload.pkg.app,
        "content-type": "application/json",
    };
}
