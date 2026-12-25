import type { StoredInspection } from "../db/catalog";
import { ServerError } from "../errors";
import { compatibilityChanges } from "../ipa/compatibility";
import type { ReprovisionTarget } from "./target";

/**
 * Refuses an IPA that is not the target build signed again: the same team, bundle identifier,
 * version, build, signing mode, extensions, presence scheme once inspected and compatibility
 * entitlements, with the app and every extension provisioned for the same devices.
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
    refuseCompatibilityChanges(target, inspection);
    refuseInconsistentDevices(inspection);
}

/**
 * The app's and each extension's compatibility entitlements must stay the same. An extension is
 * compared only when the build kept its entitlements, which builds stored before then did not.
 */
function refuseCompatibilityChanges(
    { artifact }: ReprovisionTarget,
    inspection: StoredInspection,
): void {
    const changes = compatibilityChanges(artifact.compatibility, inspection.compatibility);
    if (changes.length > 0) {
        throw new ServerError(
            "reprovision.compatibility-change",
            `The IPA changes ${changes.map(change => change.kind).join(", ")}, which can affect installed copies. Publish it as a new build instead.`,
            { facts: { compatibilityChanges: changes } },
        );
    }
    const extensions = (inspection.extensions ?? []).flatMap(extension => {
        const before = artifact.extensions?.find(stored => stored.bundleId === extension.bundleId);
        if (!before?.compatibility || !extension.compatibility) return [];
        const changed = compatibilityChanges(before.compatibility, extension.compatibility);
        return changed.length > 0
            ? [{ bundleId: extension.bundleId, compatibilityChanges: changed }]
            : [];
    });
    if (extensions.length > 0) {
        const named = extensions.map(
            ({ bundleId, compatibilityChanges: changed }) =>
                `${bundleId} (${changed.map(change => change.kind).join(", ")})`,
        );
        throw new ServerError(
            "reprovision.compatibility-change",
            `The IPA changes the entitlements of the app extension ${named.join(", ")}, which can affect installed copies. Publish it as a new build instead.`,
            { facts: { extensions } },
        );
    }
}

function refuseInconsistentDevices(inspection: StoredInspection): void {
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
    // Neither a build never inspected nor an inspection stored before schemes were read has one to compare.
    if (
        artifact.presenceSchemeInspectedAt !== null &&
        inspection.presenceScheme !== undefined &&
        inspection.presenceScheme !== artifact.presenceScheme
    )
        differences.push("presenceScheme");
    return differences;
}

function sameMembers(a: readonly string[], b: readonly string[]): boolean {
    const left = new Set(a);
    const right = new Set(b);
    return left.size === right.size && [...left].every(value => right.has(value));
}
