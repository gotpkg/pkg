import { and, eq, isNull } from "drizzle-orm";

import type { ActiveMember, ServerContext } from "../context";
import { devices } from "../db/provisioning";
import { validLabel } from "./label";
import {
    deviceNotFound,
    deviceRows,
    type EnrolledDevice,
    loadDevice,
    presentDevices,
} from "./views";

export interface MyDevices {
    /** Newest first. */
    readonly items: EnrolledDevice[];
    /** How many devices a member may enroll. */
    readonly limit: number;
}

function ownDevice(actor: ActiveMember, deviceId: string) {
    return and(
        eq(devices.id, deviceId),
        eq(devices.memberId, actor.memberId),
        isNull(devices.removedAt),
    );
}

export async function listMyDevices(
    context: ServerContext,
    actor: ActiveMember,
): Promise<MyDevices> {
    const rows = await deviceRows(
        context,
        and(eq(devices.memberId, actor.memberId), isNull(devices.removedAt)),
    );
    return {
        items: await presentDevices(context, actor, rows),
        limit: context.config.public.deviceLimit,
    };
}

/** Renames one of the member's devices; a patch without a label changes nothing. */
export async function updateMyDevice(
    context: ServerContext,
    actor: ActiveMember,
    deviceId: string,
    patch: { readonly label?: string },
): Promise<EnrolledDevice> {
    if (patch.label !== undefined) {
        await context.persistence.db
            .update(devices)
            .set({ label: validLabel(patch.label), updatedAt: context.clock.now() })
            .where(ownDevice(actor, deviceId));
    }
    return loadDevice(context, actor, ownDevice(actor, deviceId));
}

/**
 * Removes one of the member's devices: provisioning profiles the server generates from now on
 * leave it out. Its registration with Apple stays, since Apple never gives a device slot back.
 */
export async function removeMyDevice(
    context: ServerContext,
    actor: ActiveMember,
    deviceId: string,
): Promise<void> {
    const now = context.clock.now();
    const removed = await context.persistence.db
        .update(devices)
        .set({ removedAt: now, updatedAt: now })
        .where(ownDevice(actor, deviceId))
        .returning({ id: devices.id });
    if (removed.length === 0) throw deviceNotFound();
}
