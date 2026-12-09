import type { NotificationDelivery, ServerConfig } from "@gotpkg/server-core";
import { createContainerNotificationDelivery } from "@gotpkg/server-node/apns/container-client";

import { APNS_SENDER_INSTANCE } from "./apns-sender-container";
import { apnsSenderSecret } from "./apns-sender-secret";

/**
 * The Worker's APNs delivery: the private sender Container, or none when the server has no APNs
 * key. Imported as `#notification-delivery`, which the end-to-end build replaces
 * (vite.config.ts); production builds contain only this module.
 */
export async function createNotificationDelivery(
    env: Env,
    config: ServerConfig,
): Promise<NotificationDelivery | null> {
    if (config.private.apns === null) {
        return null;
    }
    const sender = env.APNS_SENDER.getByName(APNS_SENDER_INSTANCE);
    return createContainerNotificationDelivery({
        fetch: request => sender.fetch(request),
        secret: await apnsSenderSecret(config.private.authSecret),
    });
}
