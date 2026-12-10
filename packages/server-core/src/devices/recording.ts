import { eq } from "drizzle-orm";

import { auditStatement } from "../audit";
import type { ActiveMember, ServerContext } from "../context";
import { user } from "../db/auth-schema";
import { allowList } from "../db/membership";
import { devices } from "../db/provisioning";
import { ServerError } from "../errors";
import { memberActor } from "../membership/authorization";
import { parseMemberEmail } from "../membership/entries";
import type { AtomicStatement } from "../ports";
import { type Enablement, knownEnablement } from "../provisioning/enablement";
import { newId } from "../tokens";
import {
    activeDeviceGuard,
    activeMemberGuard,
    deviceEnrolledEvent,
    type MemberReference,
    registrationStatement,
    releaseStatement,
    type UdidHolder,
} from "./statements";

interface Recording {
    /** Normalized. */
    readonly udid: string;
    /** Validated. */
    readonly label: string;
    /** Undefined leaves an existing device's model alone. */
    readonly model: string | null | undefined;
    readonly member: MemberReference;
}

/** The active member an administrator records a device for. */
export async function recordableMember(
    context: ServerContext,
    address: string,
): Promise<MemberReference> {
    const email = parseMemberEmail(address);
    const [entry] = await context.persistence.db
        .select({ memberId: allowList.memberId, state: allowList.state, name: user.name })
        .from(allowList)
        .leftJoin(user, eq(user.id, allowList.memberId))
        .where(eq(allowList.email, email));
    if (!entry) throw new ServerError("member.not-found", `${email} is not on the allow list.`);
    if (entry.state !== "active" || entry.memberId === null || entry.name === null) {
        throw new ServerError("member.inactive", `${email} is not an active member.`);
    }
    return { memberId: entry.memberId, name: entry.name, email };
}

export interface RecordingPlan {
    readonly deviceId: string;
    readonly statements: AtomicStatement[];
    /** What a new device whose UDID Apple already enabled causes; announced once it is written. */
    readonly enabled: Enablement | null;
}

/**
 * The writes that record a device: a new one, after ending an inactive member's hold on the
 * UDID, or the member's own device with the new label and model.
 */
export async function planRecording(
    context: ServerContext,
    actor: ActiveMember,
    recording: Recording,
    holder: UdidHolder | null,
): Promise<RecordingPlan> {
    const now = context.clock.now();
    const own = holder?.memberId === recording.member.memberId ? holder : null;
    const deviceId = own?.deviceId ?? newId(context.random, "dev");
    const shared = [
        activeMemberGuard(context, recording.member.memberId),
        registrationStatement(context, recording.udid, now),
        auditStatement(context, {
            action: "device.recorded",
            actor: memberActor(actor),
            subject: deviceId,
            details: { memberId: recording.member.memberId },
        }),
    ];
    if (own) {
        const statements = [...updateOwn(context, recording, own, now), ...shared];
        return { deviceId, statements, enabled: null };
    }
    const device = {
        id: deviceId,
        udid: recording.udid,
        label: recording.label,
        model: recording.model ?? null,
        member: recording.member,
    };
    const enabled = await knownEnablement(context, device);
    const statements = [
        ...(holder ? [releaseStatement(context, holder, now)] : []),
        ...insertDevice(context, device, now),
        ...shared,
        ...(enabled?.statements ?? []),
    ];
    return { deviceId, statements, enabled };
}

function insertDevice(
    context: ServerContext,
    device: {
        readonly id: string;
        readonly udid: string;
        readonly label: string;
        readonly model: string | null;
        readonly member: MemberReference;
    },
    now: Date,
): AtomicStatement[] {
    const { id, label, model, member } = device;
    return [
        context.persistence.db.insert(devices).values({
            id,
            memberId: member.memberId,
            udid: device.udid,
            label,
            name: null,
            model,
            osBuild: null,
            enrolledAt: now,
            updatedAt: now,
        }),
        deviceEnrolledEvent(context, id, { id, label, model, member }),
    ];
}

function updateOwn(
    context: ServerContext,
    recording: Recording,
    own: UdidHolder,
    now: Date,
): AtomicStatement[] {
    return [
        activeDeviceGuard(context, own.deviceId),
        context.persistence.db
            .update(devices)
            .set({ label: recording.label, model: recording.model, updatedAt: now })
            .where(eq(devices.id, own.deviceId)),
    ];
}
