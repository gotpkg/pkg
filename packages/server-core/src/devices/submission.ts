import { eq, sql } from "drizzle-orm";

import type { ServerContext } from "../context";
import { deviceEnrollments, devices } from "../db/provisioning";
import { commit, guard } from "../persistence/atomic";
import type { AtomicStatement } from "../ports";
import { announceEnablement, type Enablement, knownEnablement } from "../provisioning/enablement";
import { hashSecret, newId } from "../tokens";
import { activeDeviceCount, type EnrollmentReturn } from "./enrollments";
import { labelMaxLength } from "./label";
import { type DeviceResponse, parseDeviceResponse } from "./response";
import {
    activeDeviceGuard,
    activeMemberGuard,
    activeMemberReference,
    deviceEnrolledEvent,
    deviceLimitGuard,
    type MemberReference,
    registrationStatement,
    releaseStatement,
    type UdidHolder,
    udidHolder,
} from "./statements";

export type EnrollmentOutcome =
    | "received"
    | "unknown"
    | "expired"
    | "used"
    | "taken"
    | "limit-reached"
    | "unsupported";

export interface EnrollmentResult {
    readonly outcome: EnrollmentOutcome;
    /** The page to send the member back to: the enrollment's, or home without one. */
    readonly returnTo: EnrollmentReturn;
}

type Enrollment = typeof deviceEnrollments.$inferSelect;
type Refusal = Exclude<EnrollmentOutcome, "received" | "unknown">;

interface Plan {
    readonly statements: AtomicStatement[];
    /** What a new device whose UDID Apple already enabled causes; announced once it is written. */
    readonly enabled: Enablement | null;
}

interface Enrolling {
    readonly enrollment: Enrollment;
    readonly response: DeviceResponse & { readonly product: string };
    readonly member: MemberReference;
    readonly now: Date;
}

const supportedProduct = /^(iPhone|iPad|iPod)/;
/** Each try re-reads the enrollment, so a lost race ends as `used` or another refusal. */
const maxTries = 3;

/**
 * Records the device that answered an enrollment's profile. The enrollment completes once: of
 * concurrent answers, one is received and the others find it used.
 */
export async function submitDeviceEnrollmentResponse(
    context: ServerContext,
    body: Uint8Array,
): Promise<EnrollmentResult> {
    const response = parseDeviceResponse(body);
    const challengeHash = await hashSecret(context.sha256, response.challenge);
    for (let attempt = 0; attempt < maxTries; attempt++) {
        const [enrollment] = await context.persistence.db
            .select()
            .from(deviceEnrollments)
            .where(eq(deviceEnrollments.challengeHash, challengeHash));
        if (!enrollment) return { outcome: "unknown", returnTo: "home" };
        const plan = await planEnrollment(context, enrollment, response);
        if (typeof plan === "string") return { outcome: plan, returnTo: enrollment.returnTo };
        if (await commit(context.persistence, plan.statements)) {
            if (plan.enabled) await announceEnablement(context, plan.enabled);
            return { outcome: "received", returnTo: enrollment.returnTo };
        }
    }
    throw new Error("The enrollment kept changing while its device's answer was recorded.");
}

async function planEnrollment(
    context: ServerContext,
    enrollment: Enrollment,
    response: DeviceResponse,
): Promise<Refusal | Plan> {
    const now = context.clock.now();
    if (enrollment.completedAt !== null) return "used";
    if (enrollment.expiresAt <= now) return "expired";
    const { product } = response;
    if (product === null || !supportedProduct.test(product)) return "unsupported";
    const member = await activeMemberReference(context, enrollment.memberId);
    // Disabling an account ends its enrollments; this is a response that raced the removal.
    if (!member) return "expired";
    const enrolling = { enrollment, response: { ...response, product }, member, now };
    const holder = await udidHolder(context, response.udid);
    if (holder?.memberId === member.memberId) {
        return { statements: refreshStatements(context, enrolling, holder), enabled: null };
    }
    if (holder?.memberActive) return "taken";
    const limit = context.config.public.deviceLimit;
    if ((await activeDeviceCount(context, member.memberId)) >= limit) return "limit-reached";
    return newDevicePlan(context, enrolling, holder);
}

async function newDevicePlan(
    context: ServerContext,
    enrolling: Enrolling,
    formerHolder: UdidHolder | null,
): Promise<Plan> {
    const { response, member, now } = enrolling;
    const id = newId(context.random, "dev");
    const label = Array.from(response.deviceName?.trim() || response.product)
        .slice(0, labelMaxLength)
        .join("");
    const device = { id, udid: response.udid, label, model: response.product, member };
    const enabled = await knownEnablement(context, device);
    const statements = [
        deviceLimitGuard(context, member.memberId, context.config.public.deviceLimit),
        ...(formerHolder ? [releaseStatement(context, formerHolder, now)] : []),
        context.persistence.db.insert(devices).values({
            id,
            memberId: member.memberId,
            udid: response.udid,
            label,
            name: response.deviceName,
            model: response.product,
            osBuild: response.version,
            enrolledAt: now,
            updatedAt: now,
        }),
        ...completionStatements(context, enrolling, { id, label }),
        ...(enabled?.statements ?? []),
    ];
    return { statements, enabled };
}

/** The member enrolled their own device again: it reports its current name, model and build. */
function refreshStatements(
    context: ServerContext,
    enrolling: Enrolling,
    holder: UdidHolder,
): AtomicStatement[] {
    const { response, now } = enrolling;
    return [
        activeDeviceGuard(context, holder.deviceId),
        context.persistence.db
            .update(devices)
            .set({
                name: response.deviceName ?? undefined,
                model: response.product,
                osBuild: response.version ?? undefined,
                updatedAt: now,
            })
            .where(eq(devices.id, holder.deviceId)),
        ...completionStatements(context, enrolling, { id: holder.deviceId, label: holder.label }),
    ];
}

function completionStatements(
    context: ServerContext,
    { enrollment, response, member, now }: Enrolling,
    device: { readonly id: string; readonly label: string },
): AtomicStatement[] {
    const { db } = context.persistence;
    return [
        guard(
            db,
            sql`exists (select 1 from ${deviceEnrollments} where ${deviceEnrollments.id} = ${enrollment.id}
                and ${deviceEnrollments.completedAt} is null
                and ${deviceEnrollments.expiresAt} > ${now.getTime()})`,
        ),
        activeMemberGuard(context, member.memberId),
        db
            .update(deviceEnrollments)
            .set({ completedAt: now, deviceId: device.id })
            .where(eq(deviceEnrollments.id, enrollment.id)),
        registrationStatement(context, response.udid, now),
        deviceEnrolledEvent(context, enrollment.id, { ...device, model: response.product, member }),
    ];
}
