import { and, asc, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";

import type { ServerContext } from "../context";
import { appleDevices, devices } from "../db/provisioning";
import { retryDelayMs } from "../notifications/backoff";
import { commit, guard } from "../persistence/atomic";
import type { AppleDeveloper } from "../ports";
import { newId } from "../tokens";
import { appleDeviceName, type RegistrationOutcome, registrationStep } from "./apple-step";
import { announceEnablement, type CoverageLoader, coverageLoader, enablement } from "./enablement";
import { type HeldDevice, heldDevicesByUdid } from "./held-devices";

export interface RegistrationSummary {
    readonly claimed: number;
    readonly enabled: number;
    readonly processing: number;
    readonly retrying: number;
    readonly failed: number;
    /** Pending UDIDs no active device holds, tried again later. */
    readonly skipped: number;
}

type Registration = typeof appleDevices.$inferSelect;
type Due = Registration & { readonly state: "pending" | "processing" };

/**
 * Registers due devices with the operator's Apple team, under a lease, so concurrent runs never
 * handle one device twice. Without an App Store Connect key it does nothing.
 */
export async function drainDeviceRegistrations(
    context: ServerContext,
): Promise<RegistrationSummary> {
    const { apple } = context;
    if (!apple) return summarize([]);
    const owner = newId(context.random, "reg");
    const claimed = await claimDue(context, owner);
    const held = await heldDevicesByUdid(
        context,
        claimed.map(row => row.udid),
    );
    const coverage = coverageLoader(context);
    const outcomes: RegistrationOutcome[] = [];
    for (const row of claimed) {
        outcomes.push(
            await handle(context, apple, owner, row, held.get(row.udid) ?? null, coverage),
        );
    }
    return summarize(outcomes);
}

/** Takes one leased registration a step further and records where it got. */
async function handle(
    context: ServerContext,
    apple: AppleDeveloper,
    owner: string,
    row: Due,
    device: HeldDevice | null,
    coverage: CoverageLoader,
): Promise<RegistrationOutcome> {
    const outcome = await registrationStep(apple, {
        udid: row.udid,
        state: row.state,
        appleId: row.appleId,
        name: device ? appleDeviceName(device.member.name, device.label) : null,
    });
    const now = context.clock.now();
    const enabled =
        outcome.kind === "enabled" && device
            ? await enablement(context, device, now, coverage)
            : null;
    const committed = await commit(context.persistence, [
        leaseHeld(context, owner, row.udid),
        recordOutcome(context, owner, row, outcome, now),
        ...(enabled?.statements ?? []),
    ]);
    if (committed && enabled) await announceEnablement(context, enabled);
    return outcome;
}

async function claimDue(context: ServerContext, owner: string): Promise<Due[]> {
    const { db } = context.persistence;
    const { limits } = context.config;
    const now = context.clock.now();
    // A UDID no active device holds waits, with its history, until one is enrolled again.
    const due = and(
        inArray(appleDevices.state, ["pending", "processing"]),
        lte(appleDevices.nextAttemptAt, now),
        or(isNull(appleDevices.leaseUntil), lte(appleDevices.leaseUntil, now)),
        sql`exists (select 1 from ${devices} where ${devices.udid} = ${appleDevices.udid}
            and ${devices.removedAt} is null)`,
    );
    const candidates = db
        .select({ udid: appleDevices.udid })
        .from(appleDevices)
        .where(due)
        .orderBy(asc(appleDevices.nextAttemptAt))
        .limit(limits.registrationBatchSize);
    // One statement takes the lease, so two runs never claim the same device.
    await db
        .update(appleDevices)
        .set({
            leaseOwner: owner,
            leaseUntil: new Date(now.getTime() + limits.registrationLeaseMs),
        })
        .where(and(inArray(appleDevices.udid, candidates), due));
    const rows = await db.select().from(appleDevices).where(eq(appleDevices.leaseOwner, owner));
    return rows.filter((row): row is Due => row.state === "pending" || row.state === "processing");
}

function leaseHeld(context: ServerContext, owner: string, udid: string) {
    return guard(
        context.persistence.db,
        sql`exists (select 1 from ${appleDevices} where ${appleDevices.udid} = ${udid}
            and ${appleDevices.leaseOwner} = ${owner})`,
    );
}

function recordOutcome(
    context: ServerContext,
    owner: string,
    row: Due,
    outcome: RegistrationOutcome,
    now: Date,
) {
    const { limits } = context.config;
    const later = (delayMs: number) => new Date(now.getTime() + delayMs);
    const changes = (() => {
        switch (outcome.kind) {
            case "enabled":
                return {
                    state: "enabled" as const,
                    appleId: outcome.appleId,
                    detail: null,
                    attempts: 0,
                    enabledAt: now,
                    updatedAt: now,
                };
            case "processing":
                return {
                    state: "processing" as const,
                    appleId: outcome.appleId,
                    detail: null,
                    attempts: 0,
                    nextAttemptAt: later(limits.registrationProcessingPollMs),
                    updatedAt: now,
                };
            case "transient": {
                const attempts = row.attempts + 1;
                const delay = retryDelayMs(
                    attempts,
                    limits.registrationRetryBaseMs,
                    limits.registrationRetryMaxMs,
                );
                const nextAttemptAt = later(delay);
                return { attempts, detail: outcome.detail, nextAttemptAt, updatedAt: now };
            }
            case "permanent":
                return {
                    state: "failed" as const,
                    attempts: row.attempts + 1,
                    detail: outcome.detail,
                    updatedAt: now,
                };
            case "skipped":
                return { nextAttemptAt: later(limits.registrationRetryBaseMs) };
        }
    })();
    return context.persistence.db
        .update(appleDevices)
        .set({ ...changes, leaseOwner: null, leaseUntil: null })
        .where(and(eq(appleDevices.udid, row.udid), eq(appleDevices.leaseOwner, owner)));
}

function summarize(outcomes: readonly RegistrationOutcome[]): RegistrationSummary {
    const count = (kind: RegistrationOutcome["kind"]) =>
        outcomes.filter(outcome => outcome.kind === kind).length;
    return {
        claimed: outcomes.length,
        enabled: count("enabled"),
        processing: count("processing"),
        retrying: count("transient"),
        failed: count("permanent"),
        skipped: count("skipped"),
    };
}
