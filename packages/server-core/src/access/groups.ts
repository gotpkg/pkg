import { asc, count, eq, gt, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";

import { auditStatement } from "../audit";
import type { ActiveMember, ServerContext } from "../context";
import { appGroups, groupMembers, groups } from "../db/access";
import { apps } from "../db/catalog";
import { allowList } from "../db/membership";
import { ServerError } from "../errors";
import { memberActor, requireAdministrator } from "../membership/authorization";
import { cursorKey, type Page, type PageRequest, pageLimit, pageOf } from "../pagination";
import { commit } from "../persistence/atomic";
import { newId } from "../tokens";
import type { GroupReference } from "./memberships";
import { ALL_MEMBERS } from "./rule";

/** A group with how many addresses it lists and how many apps it may download. */
export interface Group extends GroupReference {
    readonly description: string | null;
    readonly memberCount: number;
    readonly appCount: number;
}

/** An app a group may download. */
export interface GroupApp {
    readonly id: string;
    readonly name: string;
    /** Whether this is the app's only group, so that without it only administrators have it. */
    readonly soleGroup: boolean;
}

export interface GroupDetails extends Group {
    readonly apps: GroupApp[];
}

export interface GroupDeletionReceipt {
    readonly group: GroupReference;
    /** The apps the group could download; `soleGroup` ones are now administrator-only. */
    readonly apps: GroupApp[];
}

type GroupRow = typeof groups.$inferSelect;

const memberCount = sql<number>`(select count(*) from ${groupMembers}
    where ${groupMembers.groupId} = ${groups.id})`.mapWith(Number);
const appCount = sql<number>`(select count(*) from ${appGroups}
    where ${appGroups.groupId} = ${groups.id})`.mapWith(Number);

/** All members first, then custom groups by name. Administrators only. */
export async function listGroups(
    context: ServerContext,
    actor: ActiveMember,
    page: PageRequest,
): Promise<Page<Group>> {
    requireAdministrator(actor);
    const limit = pageLimit(page);
    const after = cursorKey(page, 1);
    const custom = await context.persistence.db
        .select({ group: groups, memberCount, appCount })
        .from(groups)
        .where(after ? gt(groups.nameKey, String(after[0])) : undefined)
        .orderBy(asc(groups.nameKey))
        .limit(after ? limit + 1 : limit);
    const rows: Group[] = [
        ...(after ? [] : [await allMembersGroup(context)]),
        ...custom.map(row => presentGroup(row.group, row)),
    ];
    // All members sorts before every name, as the empty name key does.
    return pageOf(
        rows,
        limit,
        group => [group.builtIn ? "" : group.name.toLowerCase()],
        group => group,
    );
}

/** A group and the apps it may download, by name. Administrators only. */
export async function getGroup(
    context: ServerContext,
    actor: ActiveMember,
    groupId: string,
): Promise<GroupDetails> {
    requireAdministrator(actor);
    const group =
        groupId === ALL_MEMBERS.id
            ? await allMembersGroup(context)
            : await loadGroup(context, groupId);
    return { ...group, apps: await appsOf(context, group.id) };
}

/** Creates a custom group with no addresses and no apps. */
export async function createGroup(
    context: ServerContext,
    actor: ActiveMember,
    input: { readonly name: string; readonly description?: string | null },
): Promise<Group> {
    requireAdministrator(actor);
    const { name, nameKey } = parseName(input.name);
    const now = context.clock.now();
    const row: GroupRow = {
        id: newId(context.random, "grp"),
        name,
        nameKey,
        description: parseDescription(input.description),
        createdAt: now,
        updatedAt: now,
    };
    const committed = await commit(context.persistence, [
        context.persistence.db.insert(groups).values(row),
        auditStatement(context, {
            action: "group.created",
            actor: memberActor(actor),
            subject: row.id,
            details: { name },
        }),
    ]);
    if (!committed) throw nameTaken(name);
    return presentGroup(row, { memberCount: 0, appCount: 0 });
}

/** Renames a custom group or changes its description; absent fields stay. */
export async function updateGroup(
    context: ServerContext,
    actor: ActiveMember,
    groupId: string,
    patch: { readonly name?: string; readonly description?: string | null },
): Promise<Group> {
    requireAdministrator(actor);
    refuseBuiltIn(groupId);
    await loadGroup(context, groupId);
    const named = patch.name === undefined ? {} : parseName(patch.name);
    const described =
        patch.description === undefined ? {} : { description: parseDescription(patch.description) };
    const committed = await commit(context.persistence, [
        context.persistence.db
            .update(groups)
            .set({ ...named, ...described, updatedAt: context.clock.now() })
            .where(eq(groups.id, groupId)),
        auditStatement(context, {
            action: "group.updated",
            actor: memberActor(actor),
            subject: groupId,
            details: { ...named, ...described },
        }),
    ]);
    if (!committed) throw nameTaken(patch.name?.trim() ?? "");
    return loadGroup(context, groupId);
}

/**
 * Deletes a custom group, its addresses and its place on every app, in one write. An app it was
 * the only group of is left with none, so only administrators can see and download it.
 */
export async function deleteGroup(
    context: ServerContext,
    actor: ActiveMember,
    groupId: string,
): Promise<GroupDeletionReceipt> {
    requireAdministrator(actor);
    refuseBuiltIn(groupId);
    const group = await loadGroup(context, groupId);
    const groupApps = await appsOf(context, groupId);
    const { db } = context.persistence;
    await context.persistence.atomic([
        db.delete(groupMembers).where(eq(groupMembers.groupId, groupId)),
        db.delete(appGroups).where(eq(appGroups.groupId, groupId)),
        db.delete(groups).where(eq(groups.id, groupId)),
        auditStatement(context, {
            action: "group.deleted",
            actor: memberActor(actor),
            subject: groupId,
            details: {
                name: group.name,
                administratorOnlyApps: groupApps.filter(app => app.soleGroup).map(app => app.id),
            },
        }),
    ]);
    return { group: { id: group.id, name: group.name, builtIn: false }, apps: groupApps };
}

export function refuseBuiltIn(groupId: string): void {
    if (groupId === ALL_MEMBERS.id) {
        throw new ServerError(
            "group.built-in",
            "All members always holds every invited or active address; it cannot be changed.",
        );
    }
}

/** A custom group with its counts, or `group.not-found`. */
export async function loadGroup(context: ServerContext, groupId: string): Promise<Group> {
    const [row] = await context.persistence.db
        .select({ group: groups, memberCount, appCount })
        .from(groups)
        .where(eq(groups.id, groupId));
    if (!row) throw new ServerError("group.not-found", "No group has this ID.");
    return presentGroup(row.group, row);
}

async function allMembersGroup(context: ServerContext): Promise<Group> {
    const { db } = context.persistence;
    const [members] = await db
        .select({ total: count() })
        .from(allowList)
        .where(ne(allowList.state, "disabled"));
    const [assigned] = await db
        .select({ total: count() })
        .from(appGroups)
        .where(eq(appGroups.groupId, ALL_MEMBERS.id));
    return {
        id: ALL_MEMBERS.id,
        name: ALL_MEMBERS.name,
        description: null,
        builtIn: true,
        memberCount: members?.total ?? 0,
        appCount: assigned?.total ?? 0,
    };
}

const others = alias(appGroups, "other_groups");

async function appsOf(context: ServerContext, groupId: string): Promise<GroupApp[]> {
    const rows = await context.persistence.db
        .select({
            id: apps.id,
            name: apps.name,
            groupCount: sql<number>`(select count(*) from ${appGroups} as ${others}
                where ${others.appId} = ${apps.id})`.mapWith(Number),
        })
        .from(appGroups)
        .innerJoin(apps, eq(apps.id, appGroups.appId))
        .where(eq(appGroups.groupId, groupId))
        .orderBy(asc(apps.name), asc(apps.id));
    return rows.map(row => ({ id: row.id, name: row.name, soleGroup: row.groupCount === 1 }));
}

function presentGroup(
    row: GroupRow,
    counts: { readonly memberCount: number; readonly appCount: number },
): Group {
    return {
        id: row.id,
        name: row.name,
        description: row.description,
        builtIn: false,
        memberCount: counts.memberCount,
        appCount: counts.appCount,
    };
}

function parseName(input: string): { name: string; nameKey: string } {
    const name = input.trim();
    if (name === "" || name.length > 100)
        throw new ServerError("request.invalid", "Name the group in 1 to 100 characters.");
    const nameKey = name.toLowerCase();
    // All members' name and ID both stay unambiguous wherever a group is named by either.
    if (nameKey === ALL_MEMBERS.name.toLowerCase() || nameKey === ALL_MEMBERS.id)
        throw nameTaken(name);
    return { name, nameKey };
}

function parseDescription(input: string | null | undefined): string | null {
    const description = input?.trim() ?? "";
    if (description.length > 500)
        throw new ServerError(
            "request.invalid",
            "A group's description has at most 500 characters.",
        );
    return description === "" ? null : description;
}

function nameTaken(name: string): ServerError {
    return new ServerError("group.name-taken", `Another group is already named ${name}.`);
}
