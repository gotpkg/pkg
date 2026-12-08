import type { NotificationDelivery } from "@gotpkg/store-core";

/** The APNs reason every scripted delivery fails with: a permanent refusal, never retried. */
export const SCRIPTED_FAILURE = "TopicDisallowed";

/** Stands in for APNs in the end-to-end stores: every delivery fails permanently. */
export function scriptedNotificationDelivery(): NotificationDelivery {
    return {
        async send(deliveries) {
            return deliveries.map(delivery => ({
                id: delivery.id,
                outcome: "permanent" as const,
                reason: SCRIPTED_FAILURE,
            }));
        },
    };
}
