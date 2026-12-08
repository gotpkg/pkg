import { Container } from "@cloudflare/containers";

import { apnsSenderSecret } from "./apns-sender-secret";

/**
 * The private APNs sender: apps/server's Node sender in a Cloudflare Container, reached only
 * through this Durable Object. It accepts deliveries for the configured pkg app alone, from a
 * caller holding the secret derived from the store's auth secret.
 */
export class ApnsSender extends Container<Env> {
    override defaultPort = 8080;
    override sleepAfter = "5m";

    override async fetch(request: Request): Promise<Response> {
        // The start options are read when the Container starts, which this call may do.
        this.envVars = {
            STORE_APNS_KEY_ID: this.env.STORE_APNS_KEY_ID,
            STORE_APNS_TEAM_ID: this.env.STORE_APNS_TEAM_ID,
            STORE_APNS_PRIVATE_KEY: this.env.STORE_APNS_PRIVATE_KEY,
            STORE_PKG_BUNDLE_ID: this.env.STORE_PKG_BUNDLE_ID,
            STORE_APNS_SENDER_SECRET: await apnsSenderSecret(this.env.STORE_AUTH_SECRET),
        };
        return super.fetch(request);
    }
}
