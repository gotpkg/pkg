// Which groups list an address, and which groups may download an app: the lookups that present
// them and the statements that change them, shared by the members, groups and catalog operations.
import { asc, eq, inArray, sql } from "drizzle-orm";

import type { ServerContext } from "../context";
import { appGroups, groupMembers, groups } from "../db/access";
import { allowList } from "../db/membership";
import { ServerError } from "../errors";
import { guard } from "../persistence/atomic";
import type { AtomicStatement, ServerDatabase } from "../ports";
import { ALL_MEMBERS } from "./rule";

/** A group, named. */
export interface GroupReference {
    readonly id: string;
    readonly name: string;
    readonly builtIn: boolean;
}

const allMembers: GroupReference = { id: ALL_MEMBERS.id, name: ALL_MEMBERS.name, builtIn: true };

/**
 * The custom groups listing each address, by name. Reads every listing: D1 binds at most 100
 * parameters, and a page may hold 100 addresses.
 */
export async function groupsOfAddresses(
    db: ServerDatabase,
    emails: readonly string[],
): Promise<Map<string, GroupReference[]>> {
    const wanted = new Set(emails);
    const rows = await db
        .select({ email: groupMembers.email, id: groups.id, name: groups.name })
        .from(groupMembers)
        .innerJoin(groups, eq(groups.id, groupMembers.groupId))
        .orderBy(asc(groups.nameKey));
    const found = new Map(emails.map(email => [email, [] as GroupReference[]]));
    for (const row of rows) {
        if (wanted.has(row.email))
            found.get(row.email)?.push({ id: row.id, name: row.name, builtIn: false });
    }
    return found;
}

/** The groups that may download each app, All members first, then by name. */
export async function groupsOfApps(
    db: ServerDatabase,
    appIds: readonly string[],
): Promise<Map<string, GroupReference[]>> {
    const wanted = new Set(appIds);
    const custom = await db
        .select({ appId: appGroups.appId, id: groups.id, name: groups.name })
        .from(appGroups)
        .innerJoin(groups, eq(groups.id, appGroups.groupId))
        .orderBy(asc(groups.nameKey));
    const builtIn = await db
        .select({ appId: appGroups.appId })
        .from(appGroups)
        .where(eq(appGroups.groupId, ALL_MEMBERS.id));
    const found = new Map(appIds.map(appId => [appId, [] as GroupReference[]]));
    for (const row of builtIn) {
        if (wanted.has(row.appId)) found.get(row.appId)?.push(allMembers);
    }
    for (const row of custom) {
        if (wanted.has(row.appId))
            found.get(row.appId)?.push({ id: row.id, name: row.name, builtIn: false });
    }
    return found;
}

/**
 * `groupIds` without repeats, every one an existing custom group. All members is refused unless
 * `allowAllMembers`: nobody is added to it, but an app may name it.
 */
export async function existingGroupIds(
    context: ServerContext,
    groupIds: readonly string[],
    options: { readonly allowAllMembers: boolean },
): Promise<string[]> {
    const unique = [...new Set(groupIds)];
    if (unique.length > 100) throw new ServerError("request.invalid", "Name at most 100 groups.");
    const custom = unique.filter(id => id !== ALL_MEMBERS.id);
    if (!options.allowAllMembers && custom.length < unique.length) {
        throw new ServerError(
            "group.built-in",
            "Everyone invited or active is already in All members; it cannot be edited.",
        );
    }
    const found = custom.length
        ? await context.persistence.db
              .select({ id: groups.id })
              .from(groups)
              .where(inArray(groups.id, custom))
        : [];
    const missing = custom.filter(id => !found.some(row => row.id === id));
    if (missing.length > 0) {
        throw new ServerError("group.unknown", "A group in the request does not exist.", {
            facts: { groupIds: missing },
        });
    }
    return unique;
}

/** Adds `email` to the custom groups; groups it is already in stay. */
export function addToGroups(
    context: ServerContext,
    email: string,
    groupIds: readonly string[],
): AtomicStatement[] {
    if (groupIds.length === 0) return [];
    const addedAt = context.clock.now();
    return [
        context.persistence.db
            .insert(groupMembers)
            .values(groupIds.map(groupId => ({ groupId, email, addedAt })))
            .onConflictDoNothing(),
    ];
}

/** Takes `email` out of every custom group. */
export function leaveAllGroups(context: ServerContext, email: string): AtomicStatement {
    return context.persistence.db.delete(groupMembers).where(eq(groupMembers.email, email));
}

/** Aborts the atomic unit unless `email` is still invited or active. */
export function stillListedGuard(context: ServerContext, email: string): AtomicStatement {
    return guard(
        context.persistence.db,
        sql`exists (select 1 from ${allowList} where ${allowList.email} = ${email}
            and ${allowList.state} <> 'disabled')`,
    );
}

export function memberDisabled(email: string): ServerError {
    return new ServerError(
        "member.disabled",
        `${email}'s account is disabled, so it cannot join a group. Invite it again first.`,
    );
}
