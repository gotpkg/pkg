import { eq, sql } from "drizzle-orm";

import { auditStatement } from "../audit";
import { type App, getApp } from "../catalog/apps";
import type { ServerConfig } from "../config/config";
import type { ActiveMember, ServerContext } from "../context";
import { appGroups, groups } from "../db/access";
import { apps } from "../db/catalog";
import { ServerError } from "../errors";
import { memberActor, requireAdministrator } from "../membership/authorization";
import { commit, guard } from "../persistence/atomic";
import type { AtomicStatement } from "../ports";
import { existingGroupIds, jsonValues } from "./memberships";
import { ALL_MEMBERS } from "./rule";

/**
 * Replaces the groups that may download an app. An empty list leaves it to administrators. The
 * server's pkg app must keep All members, because members install every other app through it.
 */
export async function setAppGroups(
    context: ServerContext,
    actor: ActiveMember,
    appId: string,
    groupIds: readonly string[],
): Promise<App> {
    requireAdministrator(actor);
    const { db } = context.persistence;
    const [app] = await db.select().from(apps).where(eq(apps.id, appId));
    if (!app) throw new ServerError("app.not-found", "No app has this ID.");
    const chosen = await appGroupIds(context, app, groupIds);
    const previous = await db
        .select({ groupId: appGroups.groupId })
        .from(appGroups)
        .where(eq(appGroups.appId, appId));
    const committed = await commit(context.persistence, [
        db.delete(appGroups).where(eq(appGroups.appId, appId)),
        ...assignGroups(context, appId, chosen),
        auditStatement(context, {
            action: "app.groups-changed",
            actor: memberActor(actor),
            subject: appId,
            details: { groupIds: chosen, previous: previous.map(row => row.groupId) },
        }),
    ]);
    if (!committed) {
        throw new ServerError("group.unknown", "A group was deleted meanwhile; try again.");
    }
    return getApp(context, actor, appId);
}

/**
 * Validated groups for an app: All members alone, or existing custom groups, without repeats,
 * keeping All members on the server's pkg app. All members already holds every address a custom
 * group can, so a list naming both is refused rather than stored with an audience it hides.
 */
export async function appGroupIds(
    context: ServerContext,
    app: { readonly teamId: string; readonly bundleId: string },
    groupIds: readonly string[],
): Promise<string[]> {
    if (groupIds.includes(ALL_MEMBERS.id) && groupIds.some(id => id !== ALL_MEMBERS.id)) {
        throw new ServerError(
            "app.all-members-combined",
            "All members already includes everyone in a custom group: choose All members alone, or only custom groups.",
        );
    }
    const chosen = await existingGroupIds(context, groupIds, { allowAllMembers: true });
    if (isPkgApp(context.config, app) && !chosen.includes(ALL_MEMBERS.id)) {
        throw new ServerError(
            "app.all-members-required",
            "pkg must stay available to All members: members install every other app through it.",
        );
    }
    return chosen;
}

/**
 * Gives an app these groups, failing the atomic unit if a custom group among them was deleted
 * after they were checked: `group_id` references no table, since All members has no row.
 */
export function assignGroups(
    context: ServerContext,
    appId: string,
    groupIds: readonly string[],
): AtomicStatement[] {
    if (groupIds.length === 0) return [];
    const { db } = context.persistence;
    const custom = groupIds.filter(id => id !== ALL_MEMBERS.id);
    return [
        ...(custom.length
            ? [
                  guard(
                      db,
                      sql`(select count(*) from ${groups} where ${groups.id} in ${jsonValues(custom)}) = ${custom.length}`,
                  ),
              ]
            : []),
        db
            .insert(appGroups)
            .select(sql`select ${appId}, value from json_each(${JSON.stringify(groupIds)})`),
    ];
}

export function isPkgApp(
    config: ServerConfig,
    app: { readonly teamId: string; readonly bundleId: string },
): boolean {
    const { pkgApp } = config.public;
    return app.teamId === pkgApp.teamId && app.bundleId === pkgApp.bundleId;
}
