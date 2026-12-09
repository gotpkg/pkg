import type { ServerContext } from "@gotpkg/server-core";

import { oauthProvider } from "@better-auth/oauth-provider";
import { passkey } from "@better-auth/passkey";
import { getActiveMember } from "@gotpkg/server-core";
import * as schema from "@gotpkg/server-core/db";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { magicLink, openAPI, twoFactor, username } from "better-auth/plugins";

import { sha256Hex } from "../crypto";
import {
    apiAudience,
    COOKIE_PREFIX,
    DISABLED_PATHS,
    FRESH_SESSION_SECONDS,
    OAUTH_PAGES,
    OAUTH_SCOPES,
    TOKEN_PREFIX,
} from "./constants";
import { invitationPlugin } from "./invitations";
import { oauthClientsPlugin } from "./oauth-clients";
import { passwordPlugin, USERNAME_LENGTH } from "./password";
import { sendPasswordReset } from "./password-reset";
import { policyPlugin } from "./policy";
import { sendSignInLink } from "./sign-in-link";

export type AuthOptions = {
    context: ServerContext;
    /**
     * The request header that carries the client's address, set by the harness and never by
     * the client: `cf-connecting-ip` on Workers; on Node the header the server writes after
     * evaluating its trusted proxies. Better Auth's rate limits count requests by it.
     */
    clientAddressHeader: string;
};

const DAY_SECONDS = 24 * 60 * 60;

/**
 * Better Auth for one server. Its origin, passkey relying party, OAuth issuer and trusted origins
 * all come from the server's configuration, never from the request. Nobody can create an account
 * here: accounts come only from accepted invitations, which server-core writes itself.
 */
export function createAuth({ context, clientAddressHeader }: AuthOptions) {
    const { origin } = context.config.public;
    const hostname = new URL(origin).hostname;
    const { limits } = context.config;
    const signInLinkSeconds = Math.floor(limits.signInLinkLifetimeMs / 1000);
    return betterAuth({
        appName: "pkg",
        secret: context.config.private.authSecret,
        baseURL: origin,
        basePath: "/api/auth",
        trustedOrigins: [origin],
        database: drizzleAdapter(context.persistence.db, { provider: "sqlite", schema }),
        telemetry: { enabled: false },
        emailAndPassword: {
            enabled: true,
            disableSignUp: true,
            minPasswordLength: 12,
            maxPasswordLength: 256,
            autoSignIn: false,
            revokeSessionsOnPasswordReset: true,
            resetPasswordTokenExpiresIn: signInLinkSeconds,
            sendResetPassword: ({ user, url }) =>
                sendPasswordReset(context, { userId: user.id, email: user.email, url }),
        },
        session: {
            freshAge: FRESH_SESSION_SECONDS,
            expiresIn: 30 * DAY_SECONDS,
            updateAge: DAY_SECONDS,
            // Every request reads the session row, so a revoked session stops working at once.
            cookieCache: { enabled: false },
        },
        account: { accountLinking: { enabled: false } },
        user: { changeEmail: { enabled: false }, deleteUser: { enabled: false } },
        verification: { disableCleanup: false },
        rateLimit: { enabled: true, storage: "database" },
        advanced: {
            cookiePrefix: COOKIE_PREFIX,
            useSecureCookies: true,
            defaultCookieAttributes: { httpOnly: true, secure: true, sameSite: "lax" },
            ipAddress: { ipAddressHeaders: [clientAddressHeader] },
        },
        disabledPaths: DISABLED_PATHS,
        databaseHooks: {
            // server-core inserts accounts while redeeming an invitation; Better Auth never does.
            user: { create: { before: async () => false } },
            // Every sign-in method ends here: only active members get a session.
            session: {
                create: {
                    before: async session =>
                        (await getActiveMember(context, session.userId)) !== null,
                },
            },
        },
        plugins: [
            username({
                minUsernameLength: USERNAME_LENGTH.min,
                maxUsernameLength: USERNAME_LENGTH.max,
            }),
            twoFactor({
                // An authenticator app lists one entry per server, so its entry names the host.
                issuer: `pkg (${hostname})`,
                // TOTP is enrolled before a password exists; with a password, changing it asks
                // for the password as well.
                allowPasswordless: true,
            }),
            magicLink({
                disableSignUp: true,
                expiresIn: signInLinkSeconds,
                storeToken: { type: "custom-hasher", hash: sha256Hex },
                sendMagicLink: ({ email, url, token }) =>
                    sendSignInLink(context, { email, url, token }),
            }),
            passkey({
                rpID: hostname,
                rpName: "pkg",
                origin,
                registration: { requireSession: true },
            }),
            oauthProvider({
                loginPage: OAUTH_PAGES.login,
                consentPage: OAUTH_PAGES.consent,
                scopes: [...OAUTH_SCOPES],
                grantTypes: ["authorization_code", "refresh_token"],
                // Access tokens stay opaque, so every API request looks them up and sees
                // revocation at once.
                disableJwtPlugin: true,
                resources: [apiAudience(origin)],
                enforcePerClientResources: false,
                allowDynamicClientRegistration: false,
                storeTokens: { hash: token => sha256Hex(token) },
                prefix: {
                    opaqueAccessToken: TOKEN_PREFIX.accessToken,
                    refreshToken: TOKEN_PREFIX.refreshToken,
                },
                accessTokenExpiresIn: 60 * 60,
                refreshTokenExpiresIn: 30 * DAY_SECONDS,
                advertisedMetadata: { token_endpoint_auth_methods_supported: ["none"] },
            }),
            oauthClientsPlugin(),
            invitationPlugin(context),
            passwordPlugin(),
            policyPlugin(context),
            openAPI({ disableDefaultReference: true }),
        ],
    });
}

export type Auth = ReturnType<typeof createAuth>;
