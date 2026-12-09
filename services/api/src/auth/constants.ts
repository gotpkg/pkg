/** Better Auth's cookie prefix: the session cookie is `__Secure-pkg-server.session_token`. */
export const COOKIE_PREFIX = "pkg-server";

/** How recent a session must be for credential changes: adding a passkey, TOTP or a password. */
export const FRESH_SESSION_SECONDS = 10 * 60;

/** The scopes a native or CLI client requests: API access, and a refresh token. */
export const OAUTH_SCOPES = ["server", "offline_access"] as const;

/** The preconfigured public clients. Dynamic registration is disabled. */
export const OAUTH_CLIENTS = {
    ios: { clientId: "pkg-ios", name: "pkg for iOS", redirectUri: "pkg-server://oauth/callback" },
    cli: {
        clientId: "pkg-cli",
        name: "pkg command-line tool",
        // RFC 8252 section 7.3: any port is accepted for this loopback URI.
        redirectUri: "http://127.0.0.1/callback",
    },
} as const;

/** Prefixes that tell each kind of bearer credential apart, and that secret scanners match. */
export const TOKEN_PREFIX = {
    accessToken: "pkga_",
    refreshToken: "pkgr_",
} as const;

/** The pages the website serves for the OAuth flow. */
export const OAUTH_PAGES = { login: "/sign-in", consent: "/oauth/consent" } as const;

/** The API resource (RFC 8707) every access token is issued for: `<origin>/api`. */
export function apiAudience(origin: string): string {
    return `${origin}/api`;
}

/** Better Auth's issuer: its base URL with base path. */
export function oauthIssuer(origin: string): string {
    return `${origin}/api/auth`;
}

/**
 * Better Auth endpoints the server does not offer, so they neither answer nor appear in the
 * canonical OpenAPI document. Accounts are created only by accepting an invitation; email
 * addresses come from the allow list; names and images change through /api/me; there are no
 * social providers, email codes, trusted devices or backup-code sign-ins; and OAuth clients are
 * the two preconfigured ones.
 */
export const DISABLED_PATHS = [
    "/sign-up/email",
    "/update-user",
    "/change-email",
    "/delete-user",
    "/delete-user/callback",
    "/send-verification-email",
    "/verify-email",
    "/verify-password",
    "/update-session",
    "/sign-in/social",
    "/callback/:id",
    "/link-social",
    "/unlink-account",
    "/account-info",
    "/get-access-token",
    "/refresh-token",
    "/is-username-available",
    "/two-factor/get-totp-uri",
    "/two-factor/send-otp",
    "/two-factor/verify-otp",
    "/two-factor/verify-backup-code",
    "/two-factor/generate-backup-codes",
    "/two-factor/view-backup-codes",
    "/oauth2/register",
    "/oauth2/create-client",
    "/oauth2/get-client",
    "/oauth2/get-clients",
    "/oauth2/update-client",
    "/oauth2/delete-client",
    "/oauth2/client/rotate-secret",
    "/oauth2/public-client-prelogin",
    "/oauth2/introspect",
    "/oauth2/userinfo",
    "/oauth2/end-session",
    "/oauth2/end-session/confirm",
    "/oauth2/client/rotate-keys",
    "/oauth2/get-consent",
    "/oauth2/get-consents",
    "/oauth2/update-consent",
    "/oauth2/delete-consent",
    "/.well-known/openid-configuration",
];
