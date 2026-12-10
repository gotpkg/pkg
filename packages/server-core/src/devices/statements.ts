// What enrolling and recording a device share: who holds a UDID, and the writes that go with a
// new or refreshed device.
import { and, eq, isNull, sql } from "drizzle-orm";

import type { ServerContext } from "../context";
import { user } from "../db/auth-schema";
import { allowList } from "../db/membership";
import { appleDevices, devices } from "../db/provisioning";
import { guard } from "../persistence/atomic";
import type { AtomicStatement } from "../ports";
import { webhookEventStatement } from "../webhooks/events";

export interface MemberReference {
    readonly memberId: string;
    readonly name: string;
    readonly email: string;
}

export interface UdidHolder {
    readonly deviceId: string;
    readonly label: string;
    readonly memberId: string;
    readonly memberActive: boolean;
}

/** The device a UDID is enrolled as, unless it was removed, and whether its member is active. */
export async function udidHolder(context: ServerContext, udid: string): Promise<UdidHolder | null> {
    const [row] = await context.persistence.db
        .select({
            deviceId: devices.id,
            label: devices.label,
            memberId: devices.memberId,
            state: allowList.state,
        })
        .from(devices)
        .leftJoin(allowList, eq(allowList.memberId, devices.memberId))
        .where(and(eq(devices.udid, udid), isNull(devices.removedAt)));
    if (!row) return null;
    const { state, ...holder } = row;
    return { ...holder, memberActive: state === "active" };
}

/** The member as devices name them, or null unless they are active. */
export async function activeMemberReference(
    context: ServerContext,
    memberId: string,
): Promise<MemberReference | null> {
    const [row] = await context.persistence.db
        .select({ memberId: user.id, name: user.name, email: allowList.email })
        .from(allowList)
        .innerJoin(user, eq(user.id, allowList.memberId))
        .where(and(eq(allowList.memberId, memberId), eq(allowList.state, "active")));
    return row ?? null;
}

export function activeMemberGuard(context: ServerContext, memberId: string): AtomicStatement {
    return guard(
        context.persistence.db,
        sql`exists (select 1 from ${allowList} where ${allowList.memberId} = ${memberId}
            and ${allowList.state} = 'active')`,
    );
}

/** Aborts unless the device is still enrolled. */
export function activeDeviceGuard(context: ServerContext, deviceId: string): AtomicStatement {
    return guard(
        context.persistence.db,
        sql`exists (select 1 from ${devices} where ${devices.id} = ${deviceId}
            and ${devices.removedAt} is null)`,
    );
}

/** Aborts once the member has `limit` devices. */
export function deviceLimitGuard(
    context: ServerContext,
    memberId: string,
    limit: number,
): AtomicStatement {
    return guard(
        context.persistence.db,
        sql`(select count(*) from ${devices} where ${devices.memberId} = ${memberId}
            and ${devices.removedAt} is null) < ${limit}`,
    );
}

/** Ends an inactive member's hold on a UDID, so another member can enroll it. */
export function releaseStatement(
    context: ServerContext,
    holder: UdidHolder,
    now: Date,
): AtomicStatement {
    return context.persistence.db
        .update(devices)
        .set({ removedAt: now, updatedAt: now })
        .where(and(eq(devices.id, holder.deviceId), isNull(devices.removedAt)));
}

/** Queues the UDID's registration with Apple, unless the server already knows it. */
export function registrationStatement(
    context: ServerContext,
    udid: string,
    now: Date,
): AtomicStatement {
    return context.persistence.db
        .insert(appleDevices)
        .values({ udid, state: "pending", attempts: 0, nextAttemptAt: now, updatedAt: now })
        .onConflictDoNothing();
}

export function deviceEnrolledEvent(
    context: ServerContext,
    key: string,
    device: {
        readonly id: string;
        readonly label: string;
        readonly model: string | null;
        readonly member: MemberReference;
    },
): AtomicStatement {
    return webhookEventStatement(context, {
        key: `device.enrolled:${key}`,
        type: "device.enrolled",
        data: { device },
    });
}
