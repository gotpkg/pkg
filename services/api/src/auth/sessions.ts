import type { GenericEndpointContext } from "better-auth";

import { APIError, getSessionFromCtx } from "better-auth/api";

import { FRESH_SESSION_SECONDS } from "./constants";

/**
 * Whether the user has a verified TOTP authenticator. Password sign-in needs one; disabling or
 * replacing it makes password sign-in unavailable until a new one is verified.
 */
export async function hasVerifiedTotp(
    ctx: GenericEndpointContext,
    user: { id: string; twoFactorEnabled?: boolean | null },
): Promise<boolean> {
    if (user.twoFactorEnabled !== true) {
        return false;
    }
    const authenticator = await ctx.context.adapter.findOne<{ verified?: boolean | null }>({
        model: "twoFactor",
        where: [{ field: "userId", value: user.id }],
    });
    return authenticator !== null && authenticator.verified !== false;
}

/** Signs the user out everywhere but the session making the change. */
export async function revokeOtherSessions(
    ctx: GenericEndpointContext,
    userId: string,
    keepToken: string,
): Promise<void> {
    const sessions = await ctx.context.internalAdapter.listSessions(userId);
    const others = sessions.map(session => session.token).filter(token => token !== keepToken);
    if (others.length > 0) {
        await ctx.context.internalAdapter.deleteSessions(others);
    }
}

/** Credential changes need a session created in the last few minutes. */
export async function requireFreshSession(ctx: GenericEndpointContext): Promise<void> {
    const session = await getSessionFromCtx(ctx);
    if (session === null) {
        throw new APIError("UNAUTHORIZED", { code: "UNAUTHORIZED", message: "Unauthorized" });
    }
    const age = Date.now() - new Date(session.session.createdAt).getTime();
    if (age >= FRESH_SESSION_SECONDS * 1000) {
        throw new APIError("FORBIDDEN", {
            code: "SESSION_NOT_FRESH",
            message: "Sign in again to change how you sign in.",
        });
    }
}
