import type { ApnsVerdict } from "./types";

// Apple's reason codes: https://developer.apple.com/documentation/usernotifications/handling-notification-responses-from-apns
const INVALID_DEVICE_TOKEN = new Set([
    "BadDeviceToken",
    "DeviceTokenNotForTopic",
    "ExpiredToken",
    "Unregistered",
]);

const TRANSIENT = new Set([
    "IdleTimeout",
    "ExpiredProviderToken",
    "TooManyProviderTokenUpdates",
    "TooManyRequests",
    "InternalServerError",
    "ServiceUnavailable",
    "Shutdown",
]);

/** Classifies a non-200 APNs response by its reason code, or by status when it has none. */
export function classifyRejection(status: number, reason: string | undefined): ApnsVerdict {
    const named = reason ?? `HTTP ${status}`;
    if (status === 410 || INVALID_DEVICE_TOKEN.has(named)) {
        return { outcome: "token-invalid", reason: named };
    }
    if (status === 429 || status >= 500 || TRANSIENT.has(named)) {
        return { outcome: "retryable", reason: named };
    }
    return { outcome: "permanent", reason: named };
}
