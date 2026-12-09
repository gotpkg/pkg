import type { NotificationDelivery } from "@gotpkg/server-core";

/** Token-based provider authentication: an APNs signing key (.p8) of the pkg app's team. */
export interface ApnsCredentials {
    keyId: string;
    teamId: string;
    /** The key's PKCS #8 PEM, as Apple's .p8 download contains it. */
    privateKey: string;
}

/**
 * What APNs (or the sender before contacting it) made of one delivery. `reason` is Apple's reason
 * code when APNs answered, otherwise one of the sender's own: `TopicNotAllowed`, `BadDeviceToken`
 * (malformed before sending), `Timeout`, `ConnectionError`.
 */
export type ApnsVerdict =
    | { outcome: "accepted" }
    | { outcome: "retryable" | "token-invalid" | "permanent"; reason: string };

/** Server-core's notification delivery over APNs, plus the connections it keeps open. */
export interface ApnsSender extends NotificationDelivery {
    /** Closes the reused connections after their in-flight requests finish. */
    close(): Promise<void>;
}
