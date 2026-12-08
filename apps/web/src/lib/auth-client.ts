import { oauthProviderClient } from "@better-auth/oauth-provider/client";
import { passkeyClient } from "@better-auth/passkey/client";
import { magicLinkClient, twoFactorClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";

/**
 * Better Auth's browser client, for what needs the browser itself: the WebAuthn ceremonies, the
 * sign-in flows and signing out. It runs only in event handlers. `oauthProviderClient` adds a
 * login page's signed authorization request to each sign-in, so signing in on that page continues
 * the authorization; Better Auth's redirect plugin then follows the `{ redirect, url }` answer.
 */
export const authClient = createAuthClient({
    basePath: "/api/auth",
    plugins: [
        passkeyClient(),
        magicLinkClient(),
        // The sign-in page asks for the code itself when an answer says `twoFactorRedirect`.
        twoFactorClient({ onTwoFactorRedirect: () => {} }),
        oauthProviderClient(),
    ],
});

/** Whether a sign-in answer handed the browser on to continue an authorization request. */
export function isContinuingAuthorization(data: unknown): boolean {
    return (
        typeof data === "object" && data !== null && "redirect" in data && data.redirect === true
    );
}
