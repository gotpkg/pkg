import type { StoredInspection } from "../db/catalog";
import { ServerError } from "../errors";
import { compatibilityChanges } from "../ipa/compatibility";
import type { ReprovisionTarget } from "./target";

/**
 * Refuses an IPA that is not the target build signed again: the same team, bundle identifier,
 * version, build, signing mode, extensions and compatibility entitlements, with the app and
 * every extension provisioned for the same devices.
 */
export function refuseDifferences(target: ReprovisionTarget, inspection: StoredInspection): void {
    const differences = identityDifferences(target, inspection);
    if (differences.length > 0) {
        throw new ServerError(
            "reprovision.mismatch",
            `The IPA is not the same build signed again: its ${differences.join(", ")} differ.`,
            { facts: { differences } },
        );
    }
    const changes = compatibilityChanges(target.artifact.compatibility, inspection.compatibility);
    if (changes.length > 0) {
        throw new ServerError(
            "reprovision.compatibility-change",
            `The IPA changes ${changes.map(change => change.kind).join(", ")}, which can affect installed copies. Publish it as a new build instead.`,
            { facts: { compatibilityChanges: changes } },
        );
    }
    const upper = (udids: readonly string[]) => udids.map(udid => udid.toUpperCase());
    const appDevices = upper(inspection.provisionedDevices);
    const inconsistent = (inspection.extensions ?? [])
        .filter(extension => !sameMembers(upper(extension.provisionedDevices), appDevices))
        .map(extension => extension.bundleId);
    if (inconsistent.length > 0) {
        throw new ServerError(
            "reprovision.devices-inconsistent",
            `The profiles of ${inconsistent.join(", ")} list other devices than the app's.`,
            { facts: { extensions: inconsistent } },
        );
    }
}

/** Which of the build's identity fields the IPA changes, by name. */
function identityDifferences(
    { app, artifact }: ReprovisionTarget,
    inspection: StoredInspection,
): string[] {
    const fields: [string, string, string][] = [
        ["teamId", app.teamId, inspection.teamId],
        ["bundleId", app.bundleId, inspection.bundleId],
        ["version", artifact.version, inspection.version],
        ["build", artifact.build, inspection.build],
        ["signingMode", artifact.signingMode, inspection.signingMode],
    ];
    const differences = fields
        .filter(([, before, after]) => before !== after)
        .map(([name]) => name);
    // A build published before extensions were read, or an inspection from then, has no set to compare.
    const before = artifact.extensions?.map(extension => extension.bundleId);
    const after = inspection.extensions?.map(extension => extension.bundleId);
    if (before && after && !sameMembers(before, after)) differences.push("extensions");
    return differences;
}

function sameMembers(a: readonly string[], b: readonly string[]): boolean {
    const left = new Set(a);
    const right = new Set(b);
    return left.size === right.size && [...left].every(value => right.has(value));
}
