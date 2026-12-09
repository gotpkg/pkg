// The app-access rule, in one place. Every surface that exposes an app, and anything that acts for
// the members who may download one, asks it here: a caller may access an app exactly when they are
// an administrator, or an active member and the app is assigned to All members or to a custom
// group that lists their address.
import { and, eq, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";

import type { Role, ServerContext } from "../context";
import { appGroups, groupMembers } from "../db/access";
import { apps } from "../db/catalog";
import { allowList } from "../db/membership";

/** The built-in group every invited or active address belongs to. It has no row. */
export const ALL_MEMBERS = { id: "all-members", name: "All members" } as const;

// Aliased, so the rule's subqueries never bind to a table the enclosing query also reads.
const entry = alias(allowList, "access_entry");
const assignment = alias(appGroups, "access_assignment");
const listing = alias(groupMembers, "access_listing");

/** An allow-list entry the rule judges: values, or columns of the enclosing query. */
export interface AccessEntry {
    readonly role: Role | SQLWrapper;
    readonly email: string | SQLWrapper;
}

/**
 * The rule for one allow-list entry, as an SQL condition over the app whose ID is `appId`. The
 * caller makes sure the entry is active; `memberAppAccess` does that itself.
 */
export function entryAppAccess(entryOf: AccessEntry, appId: SQLWrapper | string): SQL {
    return sql`(${entryOf.role} = 'administrator' or exists (select 1 from ${appGroups} as ${assignment}
        where ${assignment.appId} = ${appId} and (${assignment.groupId} = ${ALL_MEMBERS.id}
        or exists (select 1 from ${groupMembers} as ${listing} where ${listing.groupId} = ${assignment.groupId}
            and ${listing.email} = ${entryOf.email}))))`;
}

/**
 * The rule for the member `memberId` (a value, or a column of the enclosing query such as a
 * grant's or a subscription's member), as an SQL condition over the app whose ID is `appId`.
 * False for a member whose allow-list entry is not active.
 */
export function memberAppAccess(memberId: SQLWrapper | string, appId: SQLWrapper | string): SQL {
    return sql`exists (select 1 from ${allowList} as ${entry} where ${entry.memberId} = ${memberId}
        and ${entry.state} = 'active' and ${entryAppAccess({ role: entry.role, email: entry.email }, appId)})`;
}

/** Whether the member may access the app now; false when either does not exist. */
export async function memberMayAccessApp(
    context: ServerContext,
    memberId: string,
    appId: string,
): Promise<boolean> {
    const [row] = await context.persistence.db
        .select({ id: apps.id })
        .from(apps)
        .where(and(eq(apps.id, appId), memberAppAccess(memberId, apps.id)));
    return row !== undefined;
}

/** The rule over one reading of the database, for code that judges many members and apps at once. */
export interface AppAccess {
    /** Whether the member may access the app; false for a member who is not active. */
    mayAccess(member: { readonly memberId: string }, appId: string): boolean;
}

/**
 * Reads the allow list, every app's groups and every group's addresses once, and answers the
 * same rule as `memberAppAccess` from them, with each member's role as the database holds it.
 */
export async function loadAppAccess(context: ServerContext): Promise<AppAccess> {
    const { db } = context.persistence;
    const entries = await db
        .select({ memberId: allowList.memberId, email: allowList.email, role: allowList.role })
        .from(allowList)
        .where(eq(allowList.state, "active"));
    const assignments = await db.select().from(appGroups);
    const listings = await db.select().from(groupMembers);
    const active = new Map(entries.map(row => [row.memberId, row]));
    const listed = new Set(listings.map(row => `${row.groupId}\n${row.email}`));
    return {
        mayAccess(member, appId) {
            const found = active.get(member.memberId);
            if (!found) return false;
            if (found.role === "administrator") return true;
            return assignments.some(
                row =>
                    row.appId === appId &&
                    (row.groupId === ALL_MEMBERS.id ||
                        listed.has(`${row.groupId}\n${found.email}`)),
            );
        },
    };
}
