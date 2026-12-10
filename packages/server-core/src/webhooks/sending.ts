import type { ServerContext } from "../context";
import { hex } from "../encoding";
import type { WebhookRequest, WebhookResponse } from "../ports";
import type { WebhookEndpointRow } from "./endpoints";
import { openWebhookSecret } from "./secrets";

/** One event for one endpoint, as its body describes it. */
export interface WebhookMessage {
    /** The delivery's ID, the same on every attempt. */
    readonly id: string;
    readonly type: string;
    readonly createdAt: Date;
    readonly data: Record<string, unknown>;
}

/** What one POST got, as administrators read it. */
export interface WebhookAttempt {
    /** Whether the endpoint answered with a 2xx status. */
    readonly delivered: boolean;
    /** Null when no answer arrived. */
    readonly status: number | null;
    /** Null when delivered. */
    readonly error: string | null;
    /** Whether a later attempt may succeed: no answer, 408, 429 or 5xx. */
    readonly retryable: boolean;
}

const UNREADABLE_SECRET =
    "The server's auth secret changed, so it cannot sign with this endpoint's secret; rotate the secret.";

const encoder = new TextEncoder();

/**
 * Signs `message` for the endpoint and posts it once. The timestamp is this attempt's, and the
 * signature the lowercase hex HMAC-SHA256, keyed with the whole secret, of the timestamp, a
 * period and the body. Posts nothing when the endpoint's secret cannot be opened.
 */
export async function sendWebhook(
    context: ServerContext,
    endpoint: WebhookEndpointRow,
    message: WebhookMessage,
): Promise<WebhookAttempt> {
    let secret: string;
    try {
        secret = await openWebhookSecret(
            context.config.private.authSecret,
            endpoint.id,
            endpoint.secretCiphertext,
        );
    } catch {
        return { delivered: false, status: null, error: UNREADABLE_SECRET, retryable: false };
    }
    const request = await signedRequest(context, endpoint.url, secret, message);
    return attemptOf(await context.webhooks.post(request));
}

async function signedRequest(
    context: ServerContext,
    url: string,
    secret: string,
    message: WebhookMessage,
): Promise<WebhookRequest> {
    const body = JSON.stringify({
        id: message.id,
        type: message.type,
        createdAt: message.createdAt.toISOString(),
        origin: context.config.public.origin,
        data: message.data,
    });
    const timestamp = String(Math.floor(context.clock.now().getTime() / 1000));
    const key = await crypto.subtle.importKey(
        "raw",
        encoder.encode(secret),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
    );
    const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(`${timestamp}.${body}`));
    return {
        url,
        body,
        timeoutMs: context.config.limits.webhookTimeoutMs,
        headers: {
            "Content-Type": "application/json",
            "User-Agent": "pkg-server",
            "Pkg-Webhook-Id": message.id,
            "Pkg-Webhook-Event": message.type,
            "Pkg-Webhook-Timestamp": timestamp,
            "Pkg-Webhook-Signature": `sha256=${hex(new Uint8Array(signature))}`,
        },
    };
}

function attemptOf(response: WebhookResponse): WebhookAttempt {
    const { status } = response;
    if (status === null) {
        return { delivered: false, status, error: response.error, retryable: true };
    }
    const delivered = status >= 200 && status < 300;
    return {
        delivered,
        status,
        error: delivered ? null : `The endpoint answered with status ${status}.`,
        retryable: status === 408 || status === 429 || status >= 500,
    };
}
