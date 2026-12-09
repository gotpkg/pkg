import type { ServerContext } from "@gotpkg/server-core";
import type { BetterAuthPlugin } from "better-auth";

import { ensureBootstrapAdministrator } from "@gotpkg/server-core";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { deleteSessionCookie } from "better-auth/cookies";

import { hasVerifiedTotp, requireFreshSession } from "./sessions";

/** Endpoints that add, change or remove a way to sign in. */
const CREDENTIAL_CHANGES = new Set([
    "/two-factor/enable",
    "/two-factor/disable",
    "/passkey/generate-register-options",
    "/passkey/verify-registration",
    "/passkey/delete-passkey",
    "/change-password",
]);

/** Every endpoint that signs in with a password. */
const PASSWORD_SIGN_INS = new Set(["/sign-in/email", "/sign-in/username"]);

/** Redirect targets a sign-in link may carry. */
const CALLBACK_FIELDS = ["callbackURL", "newUserCallbackURL", "errorCallbackURL"] as const;

/**
 * The server's rules around Better Auth's own endpoints:
 *
 * - Password sign-in always needs TOTP. A correct password for an account without a verified
 *   authenticator is answered like a wrong one, on every password endpoint, so no session exists
 *   before the TOTP challenge passes.
 * - A TOTP challenge never marks the device trusted, so the next sign-in asks again.
 * - Adding, changing or removing a credential needs a recent sign-in; changing the password signs
 *   out every other session.
 * - Sign-in links return only to paths on the server's own origin. A sign-in link request is
 *   also where the bootstrap administrator comes from: while the server has no administrator,
 *   the configured address is listed as an invited one before the request is decided.
 * - Consent is not remembered: each OAuth authorization asks the person again.
 */
export function policyPlugin(context: ServerContext) {
    return {
        id: "pkg-server-policy",
        hooks: {
            before: [
                {
                    matcher: context => CREDENTIAL_CHANGES.has(context.path ?? ""),
                    handler: createAuthMiddleware(async ctx => {
                        await requireFreshSession(ctx);
                        if (ctx.path === "/change-password") {
                            return {
                                context: { body: { ...ctx.body, revokeOtherSessions: true } },
                            };
                        }
                    }),
                },
                {
                    matcher: context => context.path === "/two-factor/verify-totp",
                    handler: createAuthMiddleware(async ctx => {
                        if (ctx.body?.trustDevice === true) {
                            throw new APIError("BAD_REQUEST", {
                                code: "TRUST_DEVICE_UNSUPPORTED",
                                message: "Every password sign-in asks for a TOTP code.",
                            });
                        }
                    }),
                },
                {
                    matcher: context => context.path === "/sign-in/magic-link",
                    handler: createAuthMiddleware(async ctx => {
                        await ensureBootstrapAdministrator(context);
                        const body = { ...ctx.body };
                        if (typeof body.email === "string") {
                            body.email = body.email.trim().toLowerCase();
                        }
                        for (const field of CALLBACK_FIELDS) {
                            if (body[field] !== undefined && !isLocalPath(body[field])) {
                                throw new APIError("BAD_REQUEST", {
                                    code: "INVALID_CALLBACK_URL",
                                    message: `${field} must be a path on this site.`,
                                });
                            }
                        }
                        return { context: { body } };
                    }),
                },
            ],
            after: [
                {
                    matcher: context => PASSWORD_SIGN_INS.has(context.path ?? ""),
                    handler: createAuthMiddleware(async ctx => {
                        const signedIn = ctx.context.newSession;
                        if (signedIn === null || (await hasVerifiedTotp(ctx, signedIn.user))) {
                            return;
                        }
                        deleteSessionCookie(ctx, true);
                        await ctx.context.internalAdapter.deleteSession(signedIn.session.token);
                        ctx.context.setNewSession(null);
                        throw new APIError("UNAUTHORIZED", {
                            code: "INVALID_EMAIL_OR_PASSWORD",
                            message: "Invalid email or password",
                        });
                    }),
                },
                {
                    matcher: context => context.path === "/oauth2/consent",
                    handler: createAuthMiddleware(async ctx => {
                        const session = await getSessionFromCtx(ctx);
                        if (session !== null) {
                            await ctx.context.adapter.deleteMany({
                                model: "oauthConsent",
                                where: [{ field: "userId", value: session.user.id }],
                            });
                        }
                    }),
                },
            ],
        },
    } satisfies BetterAuthPlugin;
}

/** A path on this origin: starts with one slash, and is not a scheme-relative URL. */
function isLocalPath(value: unknown): boolean {
    return (
        typeof value === "string" &&
        value.startsWith("/") &&
        !value.startsWith("//") &&
        !value.startsWith("/\\")
    );
}
