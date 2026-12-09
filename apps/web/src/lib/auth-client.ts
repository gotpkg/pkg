import { oauthProviderClient } from "@better-auth/oauth-provider/client";
import { passkeyClient } from "@better-auth/passkey/client";
import { createAuthClient } from "better-auth/client";
import { magicLinkClient, twoFactorClient } from "better-auth/client/plugins";

/**
 * Better Auth's browser client, for what needs the browser itself: the WebAuthn ceremonies and
 * the invitation an island accepts. `oauthProviderClient` adds a login page's signed authorization
 * request to each sign-in, so signing in on that page continues the authorization; Better Auth's
 * redirect plugin then follows the `{ redirect, url }` answer.
 */
export const authClient = createAuthClient({
    basePath: "/api/auth",
    plugins: [
        passkeyClient(),
        magicLinkClient(),
        twoFactorClient({ onTwoFactorRedirect: () => {} }),
        oauthProviderClient(),
    ],
});
