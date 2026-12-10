// Allow-list entries as administrators see them, with the custom groups that list each address.
import { and, asc, eq, gt, type SQL, sql } from "drizzle-orm";

import { groupsOfAddresses, type GroupReference } from "../access/memberships";
import type { Role, ServerContext } from "../context";
import { user } from "../db/auth-schema";
import { allowList, invitations, profileImages } from "../db/membership";
import { ServerError } from "../errors";
import { cursorKey, type Page, type PageRequest, pageLimit, pageOf } from "../pagination";
import type { ServerDatabase } from "../ports";
import { isValidEmail, normalizeEmail } from "./email";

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
    /** The custom groups listing the address, by name; All members is not among them. */
    readonly groups: GroupReference[];
    readonly addedAt: Date;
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

function presentEntry(row: EntryRow, groups: Map<string, GroupReference[]>): MemberEntry {
    return {
        email: row.email,
        state: row.state,
        role: row.role,
        memberId: row.memberId,
        name: row.state === "invited" && row.memberId === null ? null : row.name,
        image: row.imageUpdatedAt ? { updatedAt: row.imageUpdatedAt } : null,
        invitationExpiresAt:
            row.invitationExpiresAt === null ? null : new Date(row.invitationExpiresAt),
        groups: groups.get(row.email) ?? [],
        addedAt: row.addedAt,
    };
}

export async function loadEntry(
    context: ServerContext,
    email: string,
): Promise<MemberEntry | null> {
    const { db } = context.persistence;
    const [row] = await entries(db, context.clock.now(), eq(allowList.email, email));
    return row ? presentEntry(row, await groupsOfAddresses(db, [row.email])) : null;
}

/** One page of the entries `where` selects, in address order. */
export async function listEntries(
    context: ServerContext,
    where: SQL | undefined,
    page: PageRequest,
): Promise<Page<MemberEntry>> {
    const { db } = context.persistence;
    const limit = pageLimit(page);
    const after = cursorKey(page, 1);
    const rows = await entries(
        db,
        context.clock.now(),
        and(where, after ? gt(allowList.email, String(after[0])) : undefined),
    ).limit(limit + 1);
    const groups = await groupsOfAddresses(
        db,
        rows.map(row => row.email),
    );
    return pageOf(
        rows,
        limit,
        row => [row.email],
        row => presentEntry(row, groups),
    );
}
