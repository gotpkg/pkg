import type { NotificationDelivery } from "@gotpkg/server-core";

import { scriptedNotificationDelivery } from "./scripted-notification-delivery";

/** `#notification-delivery` in the end-to-end Worker build: scripted APNs, no Container. */
export async function createNotificationDelivery(): Promise<NotificationDelivery> {
    return scriptedNotificationDelivery();
}
