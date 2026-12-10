import { and, eq, ne, sql } from "drizzle-orm";

import {
    addToGroups,
    anyGroupMissing,
    existingGroupIds,
    leaveAllGroups,
    memberDisabled,
    stillListedGuard,
} from "../access/memberships";
import { auditStatement } from "../audit";
import type { ActiveMember, Role, ServerContext } from "../context";
import { user } from "../db/auth-schema";
import { allowList } from "../db/membership";
import { ServerError } from "../errors";
import type { Page, PageRequest } from "../pagination";
import { commit, guard } from "../persistence/atomic";
import type { AtomicStatement, ServerDatabase } from "../ports";
import { memberActor, requireAdministrator } from "./authorization";
import { listEntries, loadEntry, type MemberEntry, parseMemberEmail } from "./entries";
import { deliverInvitation, invitationStatements } from "./invitations";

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

export async function listMembers(
    context: ServerContext,
    actor: ActiveMember,
    page: PageRequest,
): Promise<Page<MemberEntry>> {
    requireAdministrator(actor);
    return listEntries(context, undefined, page);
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
 * when given, also sets the entry's role; groups, when given, are custom groups the address joins
 * in the same write, keeping the groups it is already in.
 */
export async function putMember(
    context: ServerContext,
    actor: ActiveMember,
    input: {
        readonly email: string;
        readonly role?: Role;
        readonly groupIds?: readonly string[];
        readonly delivery: "email" | "link";
    },
): Promise<MemberInvitationReceipt> {
    requireAdministrator(actor);
    const email = parseMemberEmail(input.email);
    const groupIds = await existingGroupIds(context, input.groupIds ?? [], {
        allowAllMembers: false,
    });
    const existing = await loadEntry(context, email);
    if (existing?.state === "active") {
        if (input.role && input.role !== existing.role)
            await changeMember(context, actor, email, { role: input.role });
        if (groupIds.length > 0) await joinGroups(context, actor, email, groupIds);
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
    const committed = await commit(context.persistence, [
        listing,
        ...addToGroups(context, email, groupIds),
        ...issued.statements,
        auditStatement(context, {
            action: existing ? "member.invited-again" : "member.added",
            actor: memberActor(actor),
            subject: email,
            details: { role, delivery: input.delivery, groupIds },
        }),
    ]);
    if (!committed) throw await refusal(context, email, groupIds, false);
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

/**
 * Changes a listed address's role, replaces its custom groups, or both, in one write; absent
 * fields stay. An active account's next request sees the change. A disabled address joins no
 * group.
 */
export async function changeMember(
    context: ServerContext,
    actor: ActiveMember,
    address: string,
    change: { readonly role?: Role; readonly groupIds?: readonly string[] },
): Promise<MemberEntry> {
    requireAdministrator(actor);
    const email = parseMemberEmail(address);
    const existing = await loadEntry(context, email);
    if (!existing) throw new ServerError("member.not-found", `${email} is not on the allow list.`);
    const groupIds =
        change.groupIds === undefined
            ? undefined
            : await existingGroupIds(context, change.groupIds, { allowAllMembers: false });
    if (groupIds?.length && existing.state === "disabled") throw memberDisabled(email);
    const { db } = context.persistence;
    const demotesAdministrator =
        change.role !== undefined &&
        existing.role === "administrator" &&
        change.role !== "administrator";
    const statements: AtomicStatement[] = [];
    if (change.role !== undefined) {
        statements.push(
            ...(demotesAdministrator ? [anotherAdministratorGuard(db, email)] : []),
            db
                .update(allowList)
                .set({ role: change.role, updatedAt: context.clock.now() })
                .where(and(eq(allowList.email, email), ne(allowList.role, change.role))),
            auditStatement(context, {
                action: "member.role-changed",
                actor: memberActor(actor),
                subject: email,
                details: { role: change.role },
            }),
        );
    }
    if (groupIds !== undefined) {
        statements.push(
            ...(groupIds.length ? [stillListedGuard(context, email)] : []),
            leaveAllGroups(context, email),
            ...addToGroups(context, email, groupIds),
            auditStatement(context, {
                action: "member.groups-changed",
                actor: memberActor(actor),
                subject: email,
                details: { groupIds },
            }),
        );
    }
    if (statements.length > 0 && !(await commit(context.persistence, statements))) {
        throw await refusal(context, email, groupIds ?? [], demotesAdministrator);
    }
    return (await loadEntry(context, email)) ?? existing;
}

async function joinGroups(
    context: ServerContext,
    actor: ActiveMember,
    email: string,
    groupIds: readonly string[],
): Promise<void> {
    const committed = await commit(context.persistence, [
        stillListedGuard(context, email),
        ...addToGroups(context, email, groupIds),
        auditStatement(context, {
            action: "member.groups-added",
            actor: memberActor(actor),
            subject: email,
            details: { groupIds },
        }),
    ]);
    if (!committed) throw await refusal(context, email, groupIds, false);
}

/** Why the database refused a change to an address's listing, role or groups. */
async function refusal(
    context: ServerContext,
    email: string,
    groupIds: readonly string[],
    demotesAdministrator: boolean,
): Promise<Error> {
    const entry = await loadEntry(context, email);
    if (!entry) return new ServerError("member.not-found", `${email} is not on the allow list.`);
    if (groupIds.length > 0 && entry.state === "disabled") return memberDisabled(email);
    if (await anyGroupMissing(context, groupIds)) {
        return new ServerError(
            "group.unknown",
            "A group was deleted meanwhile. Check the groups and try again.",
        );
    }
    if (demotesAdministrator) return lastAdministrator();
    return new Error(`Another change to ${email} happened at the same time; nothing was written.`);
}
