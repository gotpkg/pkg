// The Workers adapters, for the web app's Worker entry: D1 persistence, R2 storage and SHA-256
// through DigestStream, composed with the runtime-neutral parts into server-core's ServerContext.
import type {
    AppleDeveloper,
    EmailSender,
    NotificationDelivery,
    ServerConfig,
    ServerContext,
    WebhookTransport,
} from "@gotpkg/server-core";

import { configuredAppleDeveloper } from "../apple/app-store-connect";
import { authRevocation } from "../auth/revocation";
import { fetchWebhookTransport } from "../webhooks/transport";
import { d1Persistence } from "./d1-persistence";
import { r2Storage } from "./r2-storage";
import { digestStreamSha256 } from "./sha256";

export { d1Persistence } from "./d1-persistence";
export { r2Storage } from "./r2-storage";
export { digestStreamSha256 } from "./sha256";

export type WorkersContextOptions = {
    config: ServerConfig;
    d1: D1Database;
    r2: R2Bucket;
    email: EmailSender;
    /** The private APNs Container's sender, or null when the server has no APNs configuration. */
    notifications: NotificationDelivery | null;
    /** Tests replace App Store Connect, or its absence, and the webhook transport. */
    apple?: AppleDeveloper | null;
    webhooks?: WebhookTransport;
};

/** The server's dependencies on Workers. Creating it runs no query. */
export function workersServerContext(options: WorkersContextOptions): ServerContext {
    const persistence = d1Persistence(options.d1);
    return {
        config: options.config,
        persistence,
        storage: r2Storage(options.r2),
        clock: { now: () => new Date() },
        sha256: digestStreamSha256(),
        random: { bytes: length => crypto.getRandomValues(new Uint8Array(length)) },
        email: options.email,
        notifications: options.notifications,
        authRevocation: authRevocation(persistence),
        apple:
            options.apple === undefined ? configuredAppleDeveloper(options.config) : options.apple,
        webhooks: options.webhooks ?? fetchWebhookTransport(),
    };
}
