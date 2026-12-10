import { and, eq, isNull, lt, or, sql } from "drizzle-orm";

import { auditStatement } from "../audit";
import type { ActiveMember, ServerContext } from "../context";
import { appleDevices, devices } from "../db/provisioning";
import { ServerError } from "../errors";
import { memberActor, requireAdministrator } from "../membership/authorization";
import { cursorKey, type Page, type PageRequest, pageLimit, pageOf } from "../pagination";
import { commit, guard } from "../persistence/atomic";
import { announceEnablement } from "../provisioning/enablement";
import { normalizeUdid } from "../provisioning/udid";
import { validLabel } from "./label";
import { planRecording, recordableMember } from "./recording";
import { udidHolder } from "./statements";
import { deviceRows, type EnrolledDevice, loadDevice, presentDevices } from "./views";

export interface DeviceListRequest extends PageRequest {
    /** Only enabled devices that a current build their member may download misses. */
    readonly pending?: boolean;
}

export interface DeviceRecord {
    readonly email: string;
    readonly udid: string;
    readonly label: string;
    readonly model?: string | null;
}

/** Retries before a record that keeps losing races gives up. */
const maxTries = 3;

/** Every member's enrolled devices, newest enrollment first. */
export async function listDevices(
    context: ServerContext,
    actor: ActiveMember,
    request: DeviceListRequest,
): Promise<Page<EnrolledDevice>> {
    requireAdministrator(actor);
    const limit = pageLimit(request);
    const after = cursorKey(request, 2);
    const before = after
        ? or(
              lt(devices.enrolledAt, new Date(Number(after[0]))),
              and(
                  eq(devices.enrolledAt, new Date(Number(after[0]))),
                  lt(devices.id, String(after[1])),
              ),
          )
        : undefined;
    const pending = request.pending === true;
    const query = deviceRows(
        context,
        and(
            isNull(devices.removedAt),
            before,
            pending ? eq(appleDevices.state, "enabled") : undefined,
        ),
    );
    // Whether a build misses a device is known once it is presented, so pending reads them all.
    const rows = pending ? await query : await query.limit(limit + 1);
    const presented = await presentDevices(context, actor, rows);
    const items = pending
        ? presented.filter(device => (device.missingApps ?? []).length > 0)
        : presented;
    return pageOf(
        items.slice(0, limit + 1),
        limit,
        device => [device.enrolledAt.getTime(), device.id],
        device => device,
    );
}

/**
 * Records a device for an active member, without their device limit, for a device that cannot
 * open the enrollment profile. The member's own device keeps its ID and takes the new label and
 * model.
 */
export async function recordDevice(
    context: ServerContext,
    actor: ActiveMember,
    input: DeviceRecord,
): Promise<EnrolledDevice> {
    requireAdministrator(actor);
    const udid = normalizeUdid(input.udid);
    if (udid === null) {
        throw new ServerError(
            "device.invalid-identifier",
            "Enter the UDID: 40 hexadecimal digits, or 8 and 16 joined by a hyphen.",
        );
    }
    const label = validLabel(input.label);
    const member = await recordableMember(context, input.email);
    for (let attempt = 0; attempt < maxTries; attempt++) {
        const holder = await udidHolder(context, udid);
        if (holder && holder.memberId !== member.memberId && holder.memberActive) {
            throw new ServerError("device.taken", "This device is enrolled to another member.");
        }
        const record = await planRecording(
            context,
            actor,
            { udid, label, model: input.model, member },
            holder,
        );
        if (await commit(context.persistence, record.statements)) {
            if (record.enabled) await announceEnablement(context, record.enabled);
            return loadDevice(context, actor, eq(devices.id, record.deviceId));
        }
    }
    throw new Error("The device kept changing while it was recorded.");
}

/** Returns a device whose registration failed to pending, so the next registration run tries it. */
export async function retryDeviceRegistration(
    context: ServerContext,
    actor: ActiveMember,
    deviceId: string,
): Promise<EnrolledDevice> {
    requireAdministrator(actor);
    const enrolled = and(eq(devices.id, deviceId), isNull(devices.removedAt));
    const device = await loadDevice(context, actor, enrolled);
    const { db } = context.persistence;
    const now = context.clock.now();
    const retried = await commit(context.persistence, [
        guard(
            db,
            sql`exists (select 1 from ${appleDevices} where ${appleDevices.udid} = ${device.udid}
                and ${appleDevices.state} = 'failed')`,
        ),
        db
            .update(appleDevices)
            .set({
                state: "pending",
                detail: null,
                attempts: 0,
                nextAttemptAt: now,
                leaseOwner: null,
                leaseUntil: null,
                updatedAt: now,
            })
            .where(eq(appleDevices.udid, device.udid)),
        auditStatement(context, {
            action: "device.registration-retried",
            actor: memberActor(actor),
            subject: device.id,
        }),
    ]);
    if (!retried) {
        throw new ServerError(
            "device.registration-not-failed",
            "Only a registration Apple refused can be retried.",
        );
    }
    return loadDevice(context, actor, enrolled);
}
