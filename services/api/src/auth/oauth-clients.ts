import type { AuthContext, BetterAuthPlugin } from "better-auth";

import { createAuthMiddleware } from "better-auth/api";

import { OAUTH_CLIENTS, OAUTH_SCOPES } from "./constants";

/**
 * Seeds the two preconfigured public clients, pkg-ios and pkg-cli, before any OAuth endpoint
 * reads them. They are native clients with exactly one redirect URI each, PKCE required, and no
 * consent shortcut. Clients are never registered any other way.
 */
export function oauthClientsPlugin() {
    return {
        id: "pkg-server-oauth-clients",
        hooks: {
            before: [
                {
                    matcher: context => (context.path ?? "").startsWith("/oauth2/"),
                    handler: createAuthMiddleware(async ctx => {
                        await seedClients(ctx.context);
                    }),
                },
            ],
        },
    } satisfies BetterAuthPlugin;
}

async function seedClients(context: AuthContext): Promise<void> {
    for (const client of Object.values(OAUTH_CLIENTS)) {
        const where = [{ field: "clientId", value: client.clientId }];
        if ((await context.adapter.findOne({ model: "oauthClient", where })) !== null) {
            continue;
        }
        const now = new Date();
        try {
            await context.adapter.create({
                model: "oauthClient",
                data: {
                    clientId: client.clientId,
                    name: client.name,
                    redirectUris: [client.redirectUri],
                    tokenEndpointAuthMethod: "none",
                    applicationType: "native",
                    grantTypes: ["authorization_code", "refresh_token"],
                    responseTypes: ["code"],
                    scopes: [...OAUTH_SCOPES],
                    requirePKCE: true,
                    skipConsent: false,
                    enableEndSession: false,
                    disabled: false,
                    createdAt: now,
                    updatedAt: now,
                },
            });
        } catch (error) {
            // A concurrent request seeded it first.
            if ((await context.adapter.findOne({ model: "oauthClient", where })) === null) {
                throw error;
            }
        }
    }
}
