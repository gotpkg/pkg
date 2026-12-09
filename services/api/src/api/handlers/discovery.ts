import type { ServerContext } from "@gotpkg/server-core";

import type { ApiEnv } from "../env";
import type { RouteHandlers } from "../generated/hono.gen";

import { version } from "../../../package.json";
import { apiAudience, OAUTH_CLIENTS, OAUTH_SCOPES, oauthIssuer } from "../../auth/constants";

/** Public metadata: nothing private, every value from configuration. */
export function discoveryHandlers(
    context: ServerContext,
): Pick<RouteHandlers<ApiEnv>, "getHealth" | "getServer"> {
    const { origin, protocolVersions, updateProtocolVersions } = context.config.public;
    const issuer = oauthIssuer(origin);
    return {
        getHealth(c) {
            return c.json({ status: "ok", version }, 200);
        },

        getServer(c) {
            return c.json(
                {
                    origin,
                    protocolVersions: [...protocolVersions],
                    updateProtocolVersions: [...updateProtocolVersions],
                    signInMethods: ["passkey", "magic-link", "password-totp"],
                    oauth: {
                        issuer,
                        authorizationEndpoint: `${issuer}/oauth2/authorize`,
                        tokenEndpoint: `${issuer}/oauth2/token`,
                        revocationEndpoint: `${issuer}/oauth2/revoke`,
                        audience: apiAudience(origin),
                        scopes: [...OAUTH_SCOPES],
                        ios: {
                            clientId: OAUTH_CLIENTS.ios.clientId,
                            redirectUri: OAUTH_CLIENTS.ios.redirectUri,
                        },
                        cli: {
                            clientId: OAUTH_CLIENTS.cli.clientId,
                            redirectUri: OAUTH_CLIENTS.cli.redirectUri,
                        },
                    },
                },
                200,
            );
        },
    };
}
