import type { ServerContext } from "../context";
import type { AtomicStatement } from "../ports";
import { webhookEventStatement } from "../webhooks/events";
import { type CurrentBuild, currentBuilds, type MissingApp, missingApps } from "./coverage";
import { type AppEligibility, loadAppEligibility } from "./eligibility";
import type { HeldDevice } from "./held-devices";

export interface Enablement {
    /** The events to record with the device's change to enabled. */
    readonly statements: AtomicStatement[];
    /** The apps whose current build misses the device; administrators hear about them. */
    readonly missing: MissingApp[];
}

export interface Coverage {
    readonly builds: readonly CurrentBuild[];
    readonly eligibility: AppEligibility;
}

/** Reads the current builds and who may download them once, when a run first needs them. */
export type CoverageLoader = () => Promise<Coverage>;

export function coverageLoader(context: ServerContext): CoverageLoader {
    let loaded: Promise<Coverage> | undefined;
    return () => {
        loaded ??= Promise.all([currentBuilds(context), loadAppEligibility(context)]).then(
            ([builds, eligibility]) => ({ builds, eligibility }),
        );
        return loaded;
    };
}

/**
 * What a device's change to enabled causes: a `device.enabled` event and, when current builds
 * its member may download miss it, a `reprovision.needed` event. Keys name the device and the
 * moment it was enabled, so recording one change twice queues nothing more.
 */
export async function enablement(
    context: ServerContext,
    device: HeldDevice,
    enabledAt: Date,
    coverage: CoverageLoader,
): Promise<Enablement> {
    const { builds, eligibility } = await coverage();
    const missing = missingApps(device, builds, eligibility);
    const { memberId, name, email } = device.member;
    const reference = {
        id: device.id,
        label: device.label,
        model: device.model,
        member: { memberId, name, email },
    };
    const stamp = `${device.id}:${enabledAt.getTime()}`;
    const statements = [
        webhookEventStatement(context, {
            key: `device.enabled:${stamp}`,
            type: "device.enabled",
            data: { device: reference },
        }),
    ];
    if (missing.length > 0) {
        statements.push(
            webhookEventStatement(context, {
                key: `reprovision.needed:${stamp}`,
                type: "reprovision.needed",
                data: { device: reference, apps: missing },
            }),
        );
    }
    return { statements, missing };
}
