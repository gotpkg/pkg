import { and, eq, inArray, ne } from "drizzle-orm";

import { auditStatement } from "../audit";
import type { ActiveMember, ServerContext } from "../context";
import { groupMembers } from "../db/access";
import { allowList } from "../db/membership";
import { ServerError } from "../errors";
import { memberActor, requireAdministrator } from "../membership/authorization";
import { listEntries, loadEntry, type MemberEntry, parseMemberEmail } from "../membership/entries";
import type { Page, PageRequest } from "../pagination";
import { commit } from "../persistence/atomic";
import { loadGroup, refuseBuiltIn } from "./groups";
import { addToGroups, memberDisabled, stillListedGuard } from "./memberships";
import { ALL_MEMBERS } from "./rule";

/** A group's addresses, in address order: every invited or active one for All members. */
export async function listGroupMembers(
    context: ServerContext,
    actor: ActiveMember,
    groupId: string,
    page: PageRequest,
): Promise<Page<MemberEntry>> {
    requireAdministrator(actor);
    if (groupId === ALL_MEMBERS.id) {
        return listEntries(context, ne(allowList.state, "disabled"), page);
    }
    await loadGroup(context, groupId);
    const listed = context.persistence.db
        .select({ email: groupMembers.email })
        .from(groupMembers)
        .where(eq(groupMembers.groupId, groupId));
    return listEntries(context, inArray(allowList.email, listed), page);
}

/**
 * Adds an invited or active address to a custom group; adding one it lists changes nothing. An
 * invited address keeps the group when it joins.
 */
export async function addGroupMember(
    context: ServerContext,
    actor: ActiveMember,
    groupId: string,
    address: string,
): Promise<MemberEntry> {
    const { email, entry, listed } = await membership(context, actor, groupId, address);
    if (entry.state === "disabled") throw memberDisabled(email);
    if (listed) return entry;
    const committed = await commit(context.persistence, [
        stillListedGuard(context, email),
        ...addToGroups(context, email, [groupId]),
        auditStatement(context, {
            action: "group.member-added",
            actor: memberActor(actor),
            subject: groupId,
            details: { email },
        }),
    ]);
    if (!committed) {
        await loadGroup(context, groupId);
        throw memberDisabled(email);
    }
    return (await loadEntry(context, email)) ?? entry;
}

/**
 * Takes an address out of a custom group; removing one it does not list changes nothing. The
 * address loses at once every app it could download only through this group.
 */
export async function removeGroupMember(
    context: ServerContext,
    actor: ActiveMember,
    groupId: string,
    address: string,
): Promise<MemberEntry> {
    const { email, entry, listed } = await membership(context, actor, groupId, address);
    if (!listed) return entry;
    await context.persistence.atomic([
        context.persistence.db
            .delete(groupMembers)
            .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.email, email))),
        auditStatement(context, {
            action: "group.member-removed",
            actor: memberActor(actor),
            subject: groupId,
            details: { email },
        }),
    ]);
    return (await loadEntry(context, email)) ?? entry;
}

async function membership(
    context: ServerContext,
    actor: ActiveMember,
    groupId: string,
    address: string,
): Promise<{ email: string; entry: MemberEntry; listed: boolean }> {
    requireAdministrator(actor);
    refuseBuiltIn(groupId);
    const email = parseMemberEmail(address);
    await loadGroup(context, groupId);
    const entry = await loadEntry(context, email);
    if (!entry) throw new ServerError("member.not-found", `${email} is not on the allow list.`);
    return { email, entry, listed: entry.groups.some(group => group.id === groupId) };
}
