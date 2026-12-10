import { and, count, eq, gt, isNull } from "drizzle-orm";

import { leaveAllGroups } from "../access/memberships";
import { auditStatement } from "../audit";
import type { ActiveMember, ServerContext } from "../context";
import {
    clientInstallations,
    grants,
    installationRequests,
    launchReports,
    notificationOutbox,
    pushSubscriptions,
    updateCredentials,
} from "../db/delivery";
import { allowList, invitations, profileImages } from "../db/membership";
import { deviceEnrollments, devices } from "../db/provisioning";
import { ServerError } from "../errors";
import { commit } from "../persistence/atomic";
import type { AtomicStatement } from "../ports";
import { memberActor, requireAdministrator } from "./authorization";
import { parseMemberEmail } from "./entries";
import { anotherAdministratorGuard, lastAdministrator } from "./members";

export interface RevocationCounts {
    readonly sessions: number;
    readonly oauthTokens: number;
    readonly updateCredentials: number;
    readonly grants: number;
    readonly pushSubscriptions: number;
    readonly launchReports: number;
}

export interface MemberRemovalReceipt {
    readonly email: string;
    readonly outcome: "invitation-withdrawn" | "account-disabled" | "already-disabled";
    readonly revoked: RevocationCounts;
}

const nothingRevoked: RevocationCounts = {
    sessions: 0,
    oauthTokens: 0,
    updateCredentials: 0,
    grants: 0,
    pushSubscriptions: 0,
    launchReports: 0,
};

/**
 * Removes an address. Without an account, it leaves the allow list and its invitation stops
 * working. An account is disabled and, in the same atomic unit, loses its sessions, OAuth tokens,
 * update credentials, download grants, push subscriptions, pending notifications, launch reports,
 * installation records, profile image, enrolled devices and unfinished device enrollments. Either
 * way the address leaves every custom group. The last active administrator cannot be removed.
 */
export async function removeMember(
    context: ServerContext,
    actor: ActiveMember,
    address: string,
): Promise<MemberRemovalReceipt> {
    requireAdministrator(actor);
    const email = parseMemberEmail(address);
    const { db } = context.persistence;
    const [entry] = await db.select().from(allowList).where(eq(allowList.email, email));
    if (!entry) throw new ServerError("member.not-found", `${email} is not on the allow list.`);
    if (entry.state === "disabled")
        return { email, outcome: "already-disabled", revoked: nothingRevoked };
    const now = context.clock.now();
    const withdrawInvitations = db
        .update(invitations)
        .set({ withdrawnAt: now })
        .where(
            and(
                eq(invitations.email, email),
                isNull(invitations.consumedAt),
                isNull(invitations.withdrawnAt),
            ),
        );
    const audit = auditStatement(context, {
        action: "member.removed",
        actor: memberActor(actor),
        subject: email,
    });
    if (!entry.memberId) {
        await context.persistence.atomic([
            withdrawInvitations,
            leaveAllGroups(context, email),
            db.delete(allowList).where(and(eq(allowList.email, email), isNull(allowList.memberId))),
            audit,
        ]);
        return { email, outcome: "invitation-withdrawn", revoked: nothingRevoked };
    }
    const memberId = entry.memberId;
    const revoked = await countHoldings(context, memberId);
    const [image] = await db
        .select()
        .from(profileImages)
        .where(eq(profileImages.memberId, memberId));
    const committed = await commit(context.persistence, [
        ...(entry.role === "administrator" ? [anotherAdministratorGuard(db, email)] : []),
        db
            .update(allowList)
            .set({ state: "disabled", updatedAt: now })
            .where(eq(allowList.email, email)),
        withdrawInvitations,
        leaveAllGroups(context, email),
        ...context.authRevocation.memberStatements(memberId),
        ...revocationStatements(context, memberId, now),
        audit,
    ]);
    if (!committed) throw lastAdministrator();
    if (image) await context.storage.delete(image.storageKey);
    return { email, outcome: "account-disabled", revoked };
}

function revocationStatements(
    context: ServerContext,
    memberId: string,
    now: Date,
): AtomicStatement[] {
    const { db } = context.persistence;
    return [
        db
            .update(updateCredentials)
            .set({ revokedAt: now })
            .where(
                and(eq(updateCredentials.memberId, memberId), isNull(updateCredentials.revokedAt)),
            ),
        db.delete(grants).where(eq(grants.memberId, memberId)),
        db.delete(pushSubscriptions).where(eq(pushSubscriptions.memberId, memberId)),
        db
            .update(notificationOutbox)
            .set({ state: "cancelled", leaseOwner: null, leaseUntil: null, updatedAt: now })
            .where(
                and(
                    eq(notificationOutbox.memberId, memberId),
                    eq(notificationOutbox.state, "pending"),
                ),
            ),
        db.delete(launchReports).where(eq(launchReports.memberId, memberId)),
        db.delete(installationRequests).where(eq(installationRequests.memberId, memberId)),
        db.delete(clientInstallations).where(eq(clientInstallations.memberId, memberId)),
        db.delete(profileImages).where(eq(profileImages.memberId, memberId)),
        db
            .update(devices)
            .set({ removedAt: now, updatedAt: now })
            .where(and(eq(devices.memberId, memberId), isNull(devices.removedAt))),
        db
            .update(deviceEnrollments)
            .set({ expiresAt: now })
            .where(
                and(
                    eq(deviceEnrollments.memberId, memberId),
                    isNull(deviceEnrollments.completedAt),
                    gt(deviceEnrollments.expiresAt, now),
                ),
            ),
    ];
}

async function countHoldings(context: ServerContext, memberId: string): Promise<RevocationCounts> {
    const { db } = context.persistence;
    const total = async (query: Promise<{ total: number }[]>) => (await query)[0]?.total ?? 0;
    const auth = await context.authRevocation.countMemberCredentials(memberId);
    return {
        ...auth,
        updateCredentials: await total(
            db
                .select({ total: count() })
                .from(updateCredentials)
                .where(
                    and(
                        eq(updateCredentials.memberId, memberId),
                        isNull(updateCredentials.revokedAt),
                    ),
                ),
        ),
        grants: await total(
            db.select({ total: count() }).from(grants).where(eq(grants.memberId, memberId)),
        ),
        pushSubscriptions: await total(
            db
                .select({ total: count() })
                .from(pushSubscriptions)
                .where(eq(pushSubscriptions.memberId, memberId)),
        ),
        launchReports: await total(
            db
                .select({ total: count() })
                .from(launchReports)
                .where(eq(launchReports.memberId, memberId)),
        ),
    };
}
