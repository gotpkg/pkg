import { and, asc, eq, inArray, isNull, type SQL } from "drizzle-orm";

import type { Role, ServerContext } from "../context";
import { user } from "../db/auth-schema";
import { allowList } from "../db/membership";
import { appleDevices, devices } from "../db/provisioning";

export interface MemberReference {
    readonly memberId: string;
    readonly name: string;
    readonly email: string;
}

/** A device enrolled to an active member, which no one removed. */
export interface HeldDevice {
    readonly id: string;
    readonly udid: string;
    readonly label: string;
    readonly model: string | null;
    readonly member: MemberReference & { readonly role: Role };
}

/** The active devices of active members with these UDIDs, by UDID. */
export async function heldDevicesByUdid(
    context: ServerContext,
    udids: readonly string[],
): Promise<Map<string, HeldDevice>> {
    if (udids.length === 0) return new Map();
    const held = await selectHeld(context, inArray(devices.udid, [...udids]));
    return new Map(held.map(device => [device.udid, device]));
}

/** The active devices of active members whose registration with Apple is enabled. */
export async function enabledDevices(context: ServerContext): Promise<HeldDevice[]> {
    return selectHeld(context, eq(appleDevices.state, "enabled"));
}

async function selectHeld(context: ServerContext, condition: SQL): Promise<HeldDevice[]> {
    const rows = await context.persistence.db
        .select({
            id: devices.id,
            udid: devices.udid,
            label: devices.label,
            model: devices.model,
            memberId: devices.memberId,
            name: user.name,
            email: allowList.email,
            role: allowList.role,
        })
        .from(devices)
        .innerJoin(appleDevices, eq(appleDevices.udid, devices.udid))
        .innerJoin(user, eq(user.id, devices.memberId))
        .innerJoin(
            allowList,
            and(eq(allowList.memberId, devices.memberId), eq(allowList.state, "active")),
        )
        .where(and(isNull(devices.removedAt), condition))
        .orderBy(asc(devices.enrolledAt), asc(devices.id));
    return rows.map(({ memberId, name, email, role, ...device }) => ({
        ...device,
        member: { memberId, name, email, role },
    }));
}
