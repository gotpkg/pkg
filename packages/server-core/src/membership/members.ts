import { and, asc, eq, gt, ne, type SQL, sql } from "drizzle-orm";

import { auditStatement } from "../audit";
import type { ActiveMember, Role, ServerContext } from "../context";
import { user } from "../db/auth-schema";
import { allowList, invitations, profileImages } from "../db/membership";
import { ServerError } from "../errors";
import { cursorKey, type Page, type PageRequest, pageLimit, pageOf } from "../pagination";
import { commit, guard } from "../persistence/atomic";
import type { AtomicStatement, ServerDatabase } from "../ports";
import { memberActor, requireAdministrator } from "./authorization";
import { isValidEmail, normalizeEmail } from "./email";
import { deliverInvitation, invitationStatements } from "./invitations";

export type MemberState = "invited" | "active" | "disabled";

/** An allow-list entry as administrators see it. */
export interface MemberEntry {
    readonly email: string;
    readonly state: MemberState;
    readonly role: Role;
    readonly memberId: string | null;
    readonly name: string | null;
    readonly image: { readonly updatedAt: Date } | null;
    /** When the newest outstanding invitation stops working; null without one. */
    readonly invitationExpiresAt: Date | null;
    readonly addedAt: Date;
}

/** The member behind a credential, or null unless their allow-list entry is active. */
export async function getActiveMember(
    context: ServerContext,
    memberId: string,
): Promise<ActiveMember | null> {
    const [row] = await context.persistence.db
        .select({
            memberId: user.id,
            email: allowList.email,
            name: user.name,
            role: allowList.role,
        })
        .from(allowList)
        .innerJoin(user, eq(user.id, allowList.memberId))
        .where(and(eq(allowList.memberId, memberId), eq(allowList.state, "active")));
    return row ?? null;
}

export function parseMemberEmail(address: string): string {
    const email = normalizeEmail(address);
    if (!isValidEmail(email))
        throw new ServerError("member.invalid-email", "Enter a valid email address.");
    return email;
}

function entries(db: ServerDatabase, now: Date, where: SQL | undefined) {
    const invitationExpiresAt = sql<
        number | null
    >`(select max(${invitations.expiresAt}) from ${invitations}
        where ${invitations.email} = ${allowList.email} and ${invitations.consumedAt} is null
        and ${invitations.supersededAt} is null and ${invitations.withdrawnAt} is null
        and ${invitations.expiresAt} > ${now.getTime()})`.mapWith(Number);
    return db
        .select({
            email: allowList.email,
            state: allowList.state,
            role: allowList.role,
            memberId: allowList.memberId,
            name: user.name,
            imageUpdatedAt: profileImages.updatedAt,
            invitationExpiresAt,
            addedAt: allowList.addedAt,
        })
        .from(allowList)
        .leftJoin(user, eq(user.id, allowList.memberId))
        .leftJoin(profileImages, eq(profileImages.memberId, allowList.memberId))
        .where(where)
        .orderBy(asc(allowList.email));
}

type EntryRow = Awaited<ReturnType<typeof entries>>[number];

function presentEntry(row: EntryRow): MemberEntry {
    return {
        email: row.email,
        state: row.state,
        role: row.role,
        memberId: row.memberId,
        name: row.state === "invited" && row.memberId === null ? null : row.name,
        image: row.imageUpdatedAt ? { updatedAt: row.imageUpdatedAt } : null,
        invitationExpiresAt:
            row.invitationExpiresAt === null ? null : new Date(row.invitationExpiresAt),
        addedAt: row.addedAt,
    };
}

export async function loadEntry(
    context: ServerContext,
    email: string,
): Promise<MemberEntry | null> {
    const [row] = await entries(
        context.persistence.db,
        context.clock.now(),
        eq(allowList.email, email),
    );
    return row ? presentEntry(row) : null;
}

export async function listMembers(
    context: ServerContext,
    actor: ActiveMember,
    page: PageRequest,
): Promise<Page<MemberEntry>> {
    requireAdministrator(actor);
    const limit = pageLimit(page);
    const after = cursorKey(page, 1);
    const rows = await entries(
        context.persistence.db,
        context.clock.now(),
        after ? gt(allowList.email, String(after[0])) : undefined,
    ).limit(limit + 1);
    return pageOf(rows, limit, row => [row.email], presentEntry);
}

/** A statement that aborts unless an active administrator other than `email` remains. */
export function anotherAdministratorGuard(db: ServerDatabase, email: string): AtomicStatement {
    return guard(
        db,
        sql`exists (select 1 from ${allowList} where ${allowList.role} = 'administrator'
            and ${allowList.state} = 'active' and ${allowList.email} <> ${email})`,
    );
}

export const lastAdministrator = () =>
    new ServerError(
        "member.last-administrator",
        "The server must keep at least one active administrator.",
    );

export interface MemberInvitationReceipt {
    readonly entry: MemberEntry;
    readonly outcome: "added" | "invited-again" | "already-active";
    readonly emailSent: boolean;
    readonly emailFailure: string | null;
    readonly invitationUrl: string | null;
}

/**
 * Lists an address, or sends a new invitation to one already listed (re-inviting a disabled
 * account lets it join again with its member ID). An active account gets no invitation. A role,
 * when given, also sets the entry's role.
 */
export async function putMember(
    context: ServerContext,
    actor: ActiveMember,
    input: { readonly email: string; readonly role?: Role; readonly delivery: "email" | "link" },
): Promise<MemberInvitationReceipt> {
    requireAdministrator(actor);
    const email = parseMemberEmail(input.email);
    const existing = await loadEntry(context, email);
    if (existing?.state === "active") {
        if (input.role && input.role !== existing.role)
            await changeMemberRole(context, actor, email, input.role);
        return {
            entry: (await loadEntry(context, email)) ?? existing,
            outcome: "already-active",
            emailSent: false,
            emailFailure: null,
            invitationUrl: null,
        };
    }
    const { db } = context.persistence;
    const now = context.clock.now();
    const role = input.role ?? existing?.role ?? "member";
    const issued = await invitationStatements(
        context,
        email,
        context.config.limits.invitationLifetimeMs,
    );
    const listing = existing
        ? db
              .update(allowList)
              .set({ state: "invited", role, updatedAt: now })
              .where(eq(allowList.email, email))
        : db
              .insert(allowList)
              .values({ email, role, state: "invited", addedAt: now, updatedAt: now });
    await context.persistence.atomic([
        listing,
        ...issued.statements,
        auditStatement(context, {
            action: existing ? "member.invited-again" : "member.added",
            actor: memberActor(actor),
            subject: email,
            details: { role, delivery: input.delivery },
        }),
    ]);
    const emailSent =
        input.delivery === "email" &&
        (await deliverInvitation(context, email, issued.url, "invitation"));
    const entry = await loadEntry(context, email);
    if (!entry) throw new Error(`The allow-list entry for ${email} vanished.`);
    return {
        entry,
        outcome: existing ? "invited-again" : "added",
        emailSent,
        emailFailure:
            input.delivery === "email" && !emailSent
                ? "The email provider did not accept the invitation. Try again, or send the link another way."
                : null,
        invitationUrl: input.delivery === "link" ? issued.url : null,
    };
}

/** Changes a listed address's role; an active account's next request sees it. */
export async function changeMemberRole(
    context: ServerContext,
    actor: ActiveMember,
    address: string,
    role: Role,
): Promise<MemberEntry> {
    requireAdministrator(actor);
    const email = parseMemberEmail(address);
    const existing = await loadEntry(context, email);
    if (!existing) throw new ServerError("member.not-found", `${email} is not on the allow list.`);
    const { db } = context.persistence;
    const demotesAdministrator = existing.role === "administrator" && role !== "administrator";
    const committed = await commit(context.persistence, [
        ...(demotesAdministrator ? [anotherAdministratorGuard(db, email)] : []),
        db
            .update(allowList)
            .set({ role, updatedAt: context.clock.now() })
            .where(and(eq(allowList.email, email), ne(allowList.role, role))),
        auditStatement(context, {
            action: "member.role-changed",
            actor: memberActor(actor),
            subject: email,
            details: { role },
        }),
    ]);
    if (!committed) throw lastAdministrator();
    return (await loadEntry(context, email)) ?? existing;
}
