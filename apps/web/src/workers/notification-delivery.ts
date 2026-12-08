import { getContainer } from "@cloudflare/containers";
import type { NotificationDelivery, StoreConfig } from "@gotpkg/store-core";
import { createContainerNotificationDelivery } from "@gotpkg/store-server/apns/container-client";

import { apnsSenderSecret } from "./apns-sender-secret";

/**
 * The Worker's APNs delivery: the private sender Container, or none when the store has no APNs
 * key. Imported as `#notification-delivery`, which the end-to-end build replaces
 * (vite.config.ts); production builds contain only this module.
 */
export async function createNotificationDelivery(
    env: Env,
    config: StoreConfig,
): Promise<NotificationDelivery | null> {
    if (config.private.apns === null) {
        return null;
    }
    const sender = getContainer(env.APNS_SENDER);
    return createContainerNotificationDelivery({
        fetch: request => sender.fetch(request),
        secret: await apnsSenderSecret(config.private.authSecret),
    });
}
