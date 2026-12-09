import { eq } from "drizzle-orm";

import type { ServerContext } from "../context";
import { allowList } from "../db/membership";
import { normalizeEmail } from "./email";
import type { InvitationPurpose } from "./invitation-email";
import {
    deliverInvitation,
    findInvitation,
    invitationState,
    invitationStatements,
} from "./invitations";

/**
 * Emails a fresh invitation for the address an expired link was for, while that address is still
 * listed and has not joined. A used, superseded or withdrawn link gets nothing: a newer link, or
 * the administrator's decision, stands. Resolves the same way whether or not an email went out.
 */
export async function renewInvitation(context: ServerContext, token: string): Promise<void> {
    const found = await findInvitation(context, token);
    if (!found?.entry) return;
    if (invitationState(found.invitation, found.entry, context.clock.now()) !== "expired") return;
    await sendInvitation(
        context,
        found.entry.email,
        context.config.limits.invitationLifetimeMs,
        "invitation",
    );
}

async function sendInvitation(
    context: ServerContext,
    email: string,
    lifetimeMs: number,
    purpose: InvitationPurpose,
): Promise<boolean> {
    const issued = await invitationStatements(context, email, lifetimeMs);
    await context.persistence.atomic(issued.statements);
    return deliverInvitation(context, email, issued.url, purpose);
}

export type SignInLinkDecision =
    | { readonly action: "magic-link"; readonly memberId: string }
    | { readonly action: "invitation"; readonly emailSent: boolean }
    | { readonly action: "none" };

/**
 * Decides what a sign-in link request gets. Active members get Better Auth's magic link, which
 * the caller sends; listed addresses that have not joined get a short-lived invitation, which
 * this sends; anyone else gets nothing. Callers answer all three identically.
 */
export async function requestSignInLink(
    context: ServerContext,
    address: string,
): Promise<SignInLinkDecision> {
    const email = normalizeEmail(address);
    const [entry] = await context.persistence.db
        .select()
        .from(allowList)
        .where(eq(allowList.email, email));
    if (entry?.state === "active" && entry.memberId)
        return { action: "magic-link", memberId: entry.memberId };
    if (entry?.state !== "invited") return { action: "none" };
    const emailSent = await sendInvitation(
        context,
        email,
        context.config.limits.signInLinkLifetimeMs,
        "sign-in",
    );
    return { action: "invitation", emailSent };
}

/**
 * Lists the configured bootstrap administrator as an invited administrator when the server has no
 * administrator at all. Only proof of that mailbox, through an emailed link, activates it.
 */
export async function ensureBootstrapAdministrator(context: ServerContext): Promise<void> {
    const { db } = context.persistence;
    const [administrator] = await db
        .select({ email: allowList.email })
        .from(allowList)
        .where(eq(allowList.role, "administrator"))
        .limit(1);
    if (administrator) return;
    const email = context.config.private.adminEmail;
    const now = context.clock.now();
    await db
        .insert(allowList)
        .values({ email, role: "administrator", state: "invited", addedAt: now, updatedAt: now })
        .onConflictDoUpdate({
            target: allowList.email,
            set: { role: "administrator", updatedAt: now },
        });
}
