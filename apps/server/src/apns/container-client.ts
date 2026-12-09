import type { NotificationDelivery } from "@gotpkg/server-core";

import { DELIVERIES_PATH, deliveriesResponse } from "./container-protocol";

export interface ContainerClientOptions {
    /** Reaches the Container, such as its Durable Object stub's `fetch`. */
    fetch: (request: Request) => Promise<Response>;
    /** `PKG_SERVER_APNS_SENDER_SECRET`, the same value the Container was started with. */
    secret: string;
}

/**
 * Server-core's notification delivery through the APNs Container, for the Worker. Uses only the
 * Fetch API, so it runs in workerd. Rejects, with nothing attempted, unless the Container answers
 * with one result per delivery.
 */
export function createContainerNotificationDelivery({
    fetch,
    secret,
}: ContainerClientOptions): NotificationDelivery {
    return {
        async send(deliveries) {
            if (deliveries.length === 0) return [];
            const response = await fetch(
                new Request(`http://apns-sender${DELIVERIES_PATH}`, {
                    method: "POST",
                    headers: {
                        authorization: `Bearer ${secret}`,
                        "content-type": "application/json",
                    },
                    body: JSON.stringify({ deliveries }),
                }),
            );
            if (response.status !== 200) {
                throw new Error(`The APNs Container refused the deliveries (${response.status}).`);
            }
            return deliveriesResponse.parse(await response.json()).results;
        },
    };
}
