import type { ActiveMember } from "../src/context";
import { appleDevices, devices } from "../src/db/provisioning";
import { webhookEndpoints } from "../src/db/webhooks";
import {
    createDeviceEnrollment,
    type EnrollmentReturn,
    getDeviceEnrollmentProfile,
} from "../src/devices/enrollments";
import { isDict, parsePlist, stringAt } from "../src/plist/plist";
import type { Persistence } from "../src/ports";
import type { TestContext } from "./context";

let sequence = 0;

/** A UDID in the modern form, different on every call. */
export function nextUdid(): string {
    return `00008110-${String(++sequence).padStart(16, "0")}`;
}

/** An enrolled device and its registration, written straight to the database. */
export async function seedDevice(
    context: TestContext,
    member: ActiveMember,
    options: {
        readonly udid?: string;
        readonly label?: string;
        readonly state?: "pending" | "processing" | "enabled" | "failed";
        readonly detail?: string | null;
    } = {},
): Promise<{ id: string; udid: string }> {
    const id = `dev_seed${++sequence}`;
    const udid = options.udid ?? nextUdid();
    const now = context.clock.now();
    const { db } = context.persistence;
    await context.persistence.atomic([
        db.insert(devices).values({
            id,
            memberId: member.memberId,
            udid,
            label: options.label ?? "Seeded iPhone",
            name: options.label ?? "Seeded iPhone",
            model: "iPhone17,1",
            osBuild: "24A335",
            enrolledAt: now,
            updatedAt: now,
        }),
        db
            .insert(appleDevices)
            .values({
                udid,
                state: options.state ?? "pending",
                detail: options.detail ?? null,
                attempts: 0,
                nextAttemptAt: now,
                updatedAt: now,
            })
            .onConflictDoNothing(),
    ]);
    return { id, udid };
}

/** Starts an enrollment and reads its challenge from the profile, as iOS would. */
export async function enrollmentChallenge(
    context: TestContext,
    member: ActiveMember,
    returnTo: EnrollmentReturn = "home",
): Promise<{ id: string; challenge: string }> {
    const { id } = await createDeviceEnrollment(context, member, { returnTo });
    const profile = parsePlist((await getDeviceEnrollmentProfile(context, member, id)).bytes);
    const content = isDict(profile) ? profile.get("PayloadContent") : undefined;
    const challenge = isDict(content) ? stringAt(content, "Challenge") : null;
    if (challenge === null) throw new Error("The profile has no challenge.");
    return { id, challenge };
}

/** An enabled webhook endpoint that receives `device.enrolled`. */
export async function listenForEnrolledDevices(context: TestContext): Promise<void> {
    const now = context.clock.now();
    await context.persistence.db.insert(webhookEndpoints).values({
        id: "whk_devices",
        url: "https://hooks.example.com/pkg",
        events: ["device.enrolled"],
        description: null,
        enabled: true,
        secretCiphertext: "x",
        secretPrefix: "pkgw_abc",
        createdAt: now,
        updatedAt: now,
    });
}

/**
 * The context, but its first `writers` atomic writes wait for each other, so every writer has read
 * the state it plans from before any of them commits.
 */
export function writersMeeting(context: TestContext, writers: number): TestContext {
    const waiting: (() => void)[] = [];
    const persistence: Persistence = {
        db: context.persistence.db,
        async atomic(statements) {
            if (waiting.length < writers) {
                const { promise, resolve } = Promise.withResolvers<void>();
                waiting.push(resolve);
                if (waiting.length === writers) for (const release of waiting) release();
                await promise;
            }
            return context.persistence.atomic(statements);
        },
    };
    return { ...context, persistence };
}
