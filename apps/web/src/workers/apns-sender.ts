import { DurableObject } from "cloudflare:workers";

import { createSenderProxy, INACTIVITY_TIMEOUT_MS } from "./apns-sender-container";
import { apnsSenderSecret } from "./apns-sender-secret";

/**
 * The private APNs sender: apps/server's Node sender in a Cloudflare Container that this Durable
 * Object starts and reaches through the Durable Object Container API (`durable_object`
 * scheduling). It accepts deliveries for the configured pkg app alone, from a caller holding the
 * secret derived from the server's auth secret.
 */
export class ApnsSender extends DurableObject<Env> {
    readonly #proxy: ReturnType<typeof createSenderProxy>;

    constructor(ctx: DurableObjectState, env: Env) {
        super(ctx, env);
        const container = ctx.container;
        if (container === undefined) {
            throw new Error("ApnsSender has no container: check `containers` in wrangler.jsonc.");
        }
        // After a restart, such as a deploy, the timeout is gone while the Container still runs.
        if (container.running) {
            void ctx.blockConcurrencyWhile(() =>
                container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS),
            );
        }
        this.#proxy = createSenderProxy(container, async () => ({
            image: container.images.sender!,
            env: {
                PKG_SERVER_APNS_KEY_ID: env.PKG_SERVER_APNS_KEY_ID,
                PKG_SERVER_APNS_TEAM_ID: env.PKG_SERVER_APNS_TEAM_ID,
                PKG_SERVER_APNS_PRIVATE_KEY: env.PKG_SERVER_APNS_PRIVATE_KEY,
                PKG_SERVER_PKG_BUNDLE_ID: env.PKG_SERVER_PKG_BUNDLE_ID,
                PKG_SERVER_APNS_SENDER_SECRET: await apnsSenderSecret(env.PKG_SERVER_AUTH_SECRET),
            },
        }));
    }

    override fetch(request: Request): Promise<Response> {
        return this.#proxy.fetch(request);
    }
}
