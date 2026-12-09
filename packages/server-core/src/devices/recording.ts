import { eq } from "drizzle-orm";

import { auditStatement } from "../audit";
import type { ActiveMember, ServerContext } from "../context";
import { user } from "../db/auth-schema";
import { allowList } from "../db/membership";
import { devices } from "../db/provisioning";
import { ServerError } from "../errors";
import { memberActor } from "../membership/authorization";
import { parseMemberEmail } from "../membership/members";
import type { AtomicStatement } from "../ports";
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

/**
 * The writes that record a device: a new one, after ending an inactive member's hold on the
 * UDID, or the member's own device with the new label and model.
 */
export function recordStatements(
    context: ServerContext,
    actor: ActiveMember,
    recording: Recording,
    holder: UdidHolder | null,
): { deviceId: string; statements: AtomicStatement[] } {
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
        return { deviceId, statements: [...updateOwn(context, recording, own, now), ...shared] };
    }
    return {
        deviceId,
        statements: [
            ...(holder ? [releaseStatement(context, holder, now)] : []),
            context.persistence.db.insert(devices).values({
                id: deviceId,
                memberId: recording.member.memberId,
                udid: recording.udid,
                label: recording.label,
                name: null,
                model: recording.model ?? null,
                osBuild: null,
                enrolledAt: now,
                updatedAt: now,
            }),
            deviceEnrolledEvent(context, deviceId, {
                id: deviceId,
                label: recording.label,
                model: recording.model ?? null,
                member: recording.member,
            }),
            ...shared,
        ],
    };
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
