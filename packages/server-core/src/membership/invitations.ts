import { and, eq, isNull, sql } from "drizzle-orm";

import type { Role, ServerContext } from "../context";
import { user } from "../db/auth-schema";
import { allowList, invitations } from "../db/membership";
import { ServerError } from "../errors";
import { commit, guard } from "../persistence/atomic";
import type { AtomicStatement } from "../ports";
import { hashSecret, newId, newSecret } from "../tokens";
import { invitationEmail, type InvitationPurpose } from "./invitation-email";

export type InvitationState =
    | "valid"
    | "expired"
    | "used"
    | "superseded"
    | "withdrawn"
    | "not-found";

export interface InvitationInspection {
    readonly state: InvitationState;
    readonly email: string | null;
    readonly expiresAt: Date | null;
}

type InvitationRow = typeof invitations.$inferSelect;
type EntryRow = typeof allowList.$inferSelect;

/** The token travels in the fragment, which browsers never send to the server or its logs. */
export function invitationUrl(origin: string, token: string): string {
    return `${origin}/join#token=${token}`;
}

/** A new single-use link for a listed address, and the statements that make older ones stop working. */
export async function invitationStatements(
    context: ServerContext,
    email: string,
    lifetimeMs: number,
): Promise<{ url: string; expiresAt: Date; statements: AtomicStatement[] }> {
    const { db } = context.persistence;
    const token = newSecret(context.random);
    const now = context.clock.now();
    const expiresAt = new Date(now.getTime() + lifetimeMs);
    return {
        url: invitationUrl(context.config.public.origin, token),
        expiresAt,
        statements: [
            db
                .update(invitations)
                .set({ supersededAt: now })
                .where(and(eq(invitations.email, email), outstanding())),
            db.insert(invitations).values({
                id: newId(context.random, "inv"),
                email,
                tokenHash: await hashSecret(context.sha256, token),
                createdAt: now,
                expiresAt,
            }),
        ],
    };
}

function outstanding() {
    return and(
        isNull(invitations.consumedAt),
        isNull(invitations.supersededAt),
        isNull(invitations.withdrawnAt),
    );
}

/** Emails the link; resolves whether the provider accepted it. Failures never carry the link. */
export async function deliverInvitation(
    context: ServerContext,
    email: string,
    url: string,
    purpose: InvitationPurpose,
): Promise<boolean> {
    try {
        await context.email.send(invitationEmail(context.config.public, email, url, purpose));
        return true;
    } catch {
        return false;
    }
}

export async function findInvitation(
    context: ServerContext,
    token: string,
): Promise<{ invitation: InvitationRow; entry: EntryRow | null } | null> {
    const { db } = context.persistence;
    const tokenHash = await hashSecret(context.sha256, token);
    const [invitation] = await db
        .select()
        .from(invitations)
        .where(eq(invitations.tokenHash, tokenHash));
    if (!invitation) return null;
    const [entry] = await db.select().from(allowList).where(eq(allowList.email, invitation.email));
    return { invitation, entry: entry ?? null };
}

export function invitationState(
    invitation: InvitationRow,
    entry: EntryRow | null,
    now: Date,
): InvitationState {
    if (invitation.consumedAt) return "used";
    if (invitation.withdrawnAt || !entry || entry.state === "disabled") return "withdrawn";
    if (invitation.supersededAt) return "superseded";
    if (entry.state === "active") return "used";
    if (invitation.expiresAt <= now) return "expired";
    return "valid";
}

/** What the join page shows before asking for a name. Changes nothing. */
export async function inspectInvitation(
    context: ServerContext,
    token: string,
): Promise<InvitationInspection> {
    const found = await findInvitation(context, token);
    if (!found) return { state: "not-found", email: null, expiresAt: null };
    return {
        state: invitationState(found.invitation, found.entry, context.clock.now()),
        email: found.invitation.email,
        expiresAt: found.invitation.expiresAt,
    };
}

const refusals: Record<Exclude<InvitationState, "valid">, () => ServerError> = {
    "not-found": () =>
        new ServerError("invitation.not-found", "This invitation link is not valid."),
    expired: () => new ServerError("invitation.expired", "This invitation link has expired."),
    used: () => new ServerError("invitation.used", "This invitation link was already used."),
    superseded: () =>
        new ServerError("invitation.superseded", "A newer invitation link replaced this one."),
    withdrawn: () => new ServerError("invitation.withdrawn", "This invitation was withdrawn."),
};

/**
 * Redeems an invitation: in one atomic unit, uses the link up, creates the account (or
 * reactivates a re-invited disabled one with its member ID), and activates the allow-list entry.
 * Concurrent redemptions of one link: exactly one succeeds.
 */
export async function acceptInvitation(
    context: ServerContext,
    input: { readonly token: string; readonly name: string },
): Promise<{ memberId: string; email: string; role: Role }> {
    const name = input.name.trim();
    if (name === "" || name.length > 100) {
        throw new ServerError("member.name-required", "Enter a name of 1 to 100 characters.");
    }
    const found = await findInvitation(context, input.token);
    if (!found) throw refusals["not-found"]();
    const now = context.clock.now();
    const state = invitationState(found.invitation, found.entry, now);
    if (state !== "valid" || !found.entry)
        throw refusals[state === "valid" ? "withdrawn" : state]();
    const { invitation, entry } = found;
    const memberId = entry.memberId ?? newId(context.random, "mem");
    const { db } = context.persistence;
    const committed = await commit(context.persistence, [
        guard(
            db,
            sql`exists (select 1 from ${invitations} where ${invitations.id} = ${invitation.id}
                and ${invitations.consumedAt} is null and ${invitations.supersededAt} is null
                and ${invitations.withdrawnAt} is null and ${invitations.expiresAt} > ${now.getTime()})`,
        ),
        guard(
            db,
            sql`exists (select 1 from ${allowList} where ${allowList.email} = ${entry.email}
                and ${allowList.state} = 'invited')`,
        ),
        db.update(invitations).set({ consumedAt: now }).where(eq(invitations.id, invitation.id)),
        entry.memberId
            ? db
                  .update(user)
                  .set({ name, emailVerified: true, updatedAt: now })
                  .where(eq(user.id, memberId))
            : db.insert(user).values({
                  id: memberId,
                  name,
                  email: entry.email,
                  emailVerified: true,
                  createdAt: now,
                  updatedAt: now,
              }),
        db
            .update(allowList)
            .set({ state: "active", memberId, updatedAt: now })
            .where(eq(allowList.email, entry.email)),
    ]);
    if (!committed) {
        const after = await inspectInvitation(context, input.token);
        throw refusals[after.state === "valid" ? "used" : after.state]();
    }
    return { memberId, email: entry.email, role: entry.role };
}
