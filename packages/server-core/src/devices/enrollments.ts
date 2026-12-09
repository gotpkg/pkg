import { and, count, eq, isNull } from "drizzle-orm";

import type { ActiveMember, ServerContext } from "../context";
import { deviceEnrollments, devices } from "../db/provisioning";
import { ServerError } from "../errors";
import { hashSecret, newId } from "../tokens";
import { enrollmentChallenge, enrollmentProfileXml, uuidFromDigest } from "./enrollment-profile";
import { signProfile } from "./profile-signing";

export type EnrollmentReturn = "home" | "settings";

export interface DeviceEnrollment {
    readonly id: string;
    /** The website page iOS returns the member to. */
    readonly returnTo: EnrollmentReturn;
    readonly expiresAt: Date;
}

export interface EnrollmentProfile {
    /** An XML property list, or CMS signed data around one when the server signs profiles. */
    readonly bytes: Uint8Array;
    readonly filename: string;
}

/** How many devices a member has that they did not remove. */
export async function activeDeviceCount(context: ServerContext, memberId: string): Promise<number> {
    const [row] = await context.persistence.db
        .select({ total: count() })
        .from(devices)
        .where(and(eq(devices.memberId, memberId), isNull(devices.removedAt)));
    return row?.total ?? 0;
}

export function deviceLimitReached(limit: number): ServerError {
    return new ServerError(
        "device.limit-reached",
        `A member can have at most ${limit} devices. Remove one to enroll another.`,
    );
}

/** A short-lived, single-use enrollment bound to the member. Earlier ones keep working. */
export async function createDeviceEnrollment(
    context: ServerContext,
    actor: ActiveMember,
    input: { readonly returnTo?: EnrollmentReturn },
): Promise<DeviceEnrollment> {
    const limit = context.config.public.deviceLimit;
    if ((await activeDeviceCount(context, actor.memberId)) >= limit) {
        throw deviceLimitReached(limit);
    }
    const id = newId(context.random, "enr");
    const now = context.clock.now();
    const expiresAt = new Date(now.getTime() + context.config.limits.deviceEnrollmentLifetimeMs);
    const returnTo = input.returnTo ?? "home";
    const challenge = await enrollmentChallenge(context.config.private.authSecret, id);
    await context.persistence.db.insert(deviceEnrollments).values({
        id,
        memberId: actor.memberId,
        challengeHash: await hashSecret(context.sha256, challenge),
        returnTo,
        createdAt: now,
        expiresAt,
    });
    return { id, returnTo, expiresAt };
}

/** The profile of one of the member's own enrollments, while it can still be completed. */
export async function getDeviceEnrollmentProfile(
    context: ServerContext,
    actor: ActiveMember,
    enrollmentId: string,
): Promise<EnrollmentProfile> {
    const [enrollment] = await context.persistence.db
        .select()
        .from(deviceEnrollments)
        .where(
            and(
                eq(deviceEnrollments.id, enrollmentId),
                eq(deviceEnrollments.memberId, actor.memberId),
            ),
        );
    if (!enrollment) throw new ServerError("enrollment.not-found", "No such enrollment.");
    if (enrollment.completedAt !== null) {
        throw new ServerError("enrollment.used", "This enrollment was already completed.");
    }
    const now = context.clock.now();
    if (enrollment.expiresAt <= now) {
        throw new ServerError("enrollment.expired", "This enrollment has expired. Start again.");
    }
    const { origin } = context.config.public;
    const xml = enrollmentProfileXml({
        origin,
        uuid: uuidFromDigest(await context.sha256.digest(new TextEncoder().encode(enrollment.id))),
        challenge: await enrollmentChallenge(context.config.private.authSecret, enrollment.id),
    });
    const signing = context.config.private.profileSigning;
    return {
        bytes: signing === null ? xml : await signProfile(xml, signing, now),
        filename: `${new URL(origin).hostname}-enrollment.mobileconfig`,
    };
}
