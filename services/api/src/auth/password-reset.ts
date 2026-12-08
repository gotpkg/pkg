import type { StoreContext } from "@gotpkg/store-core";

import { getActiveMember } from "@gotpkg/store-core";
import { account } from "@gotpkg/store-core/db";
import { and, eq } from "drizzle-orm";

import { passwordResetMessage } from "../email/messages";

/**
 * Better Auth's password reset callback. Only an active member who already has a password gets a
 * link: a reset never adds a password to an account without one, because a password needs a
 * verified TOTP authenticator first. Either way the caller sees the same answer.
 */
export async function sendPasswordReset(
    context: StoreContext,
    reset: { userId: string; email: string; url: string },
): Promise<void> {
    if ((await getActiveMember(context, reset.userId)) === null) {
        return;
    }
    const [credential] = await context.persistence.db
        .select({ id: account.id })
        .from(account)
        .where(and(eq(account.userId, reset.userId), eq(account.providerId, "credential")))
        .limit(1);
    if (credential === undefined) {
        return;
    }
    const minutes = Math.round(context.config.limits.signInLinkLifetimeMs / 60_000);
    try {
        await context.email.send(
            passwordResetMessage(reset.email, context.config.public.name, reset.url, minutes),
        );
    } catch (error) {
        console.error(
            `password reset: delivery failed: ${error instanceof Error ? error.message : "unknown error"}`,
        );
    }
}
