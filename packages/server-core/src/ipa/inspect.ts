import type { ServerLimits } from "../config/limits";
import { ServerError } from "../errors";
import { isDict, type PlistDict, stringAt } from "../plist/plist";
import { compatibilityOf } from "./compatibility";
import { readExtensions } from "./extensions";
import { readAppInfo } from "./info-plist";
import type { InspectedIpa } from "./inspection";
import { iosSimulatorPlatform, readCodeSignature } from "./macho";
import { parseOrRefuse, readProfileEntry, refuseExpired } from "./metadata";
import { profileCovers, type ProvisioningProfile } from "./profile";
import { type RangeSource, readCentralDirectory, type ZipEntry } from "./zip";
import { asArchiveError, openEntry, readEntry } from "./zip-entry";

export type InspectionLimits = Pick<
    ServerLimits,
    | "zipMaxEntries"
    | "zipCentralDirectoryMaxBytes"
    | "ipaMetadataMaxBytes"
    | "ipaExecutableMaxBytes"
>;

/**
 * Reads what an IPA really is from its own Info.plist, embedded provisioning profile and the main
 * executable's code signature, and from each app extension's Info.plist and profile, through
 * ranged reads that touch only those entries. These are structural checks; they do not replace
 * Apple's signature and entitlement validation.
 */
export async function inspectIpa(
    source: RangeSource,
    limits: InspectionLimits,
    now: Date,
): Promise<InspectedIpa> {
    const entries = await readCentralDirectory(source, {
        maxEntries: limits.zipMaxEntries,
        maxCentralDirectoryBytes: limits.zipCentralDirectoryMaxBytes,
    });
    const appDirectory = singleApp(entries);
    const entry = (name: string) =>
        entries.find(candidate => candidate.name === `${appDirectory}${name}`);
    const infoEntry = entry("Info.plist");
    if (!infoEntry) throw new ServerError("ipa.metadata-invalid", "The app has no Info.plist.");
    const info = readAppInfo(
        parseOrRefuse(
            await readEntry(source, infoEntry, limits.ipaMetadataMaxBytes),
            "The app's Info.plist",
        ),
    );
    if (info.builtForSimulator) throw simulator();
    const profileEntry = entry("embedded.mobileprovision");
    if (!profileEntry) {
        throw new ServerError(
            "ipa.unsigned",
            "The app has no embedded provisioning profile, so it is not signed for devices.",
        );
    }
    const profile = await readProfileEntry(source, profileEntry, limits.ipaMetadataMaxBytes);
    const executableEntry = entry(info.executable);
    if (!executableEntry)
        throw new ServerError("ipa.metadata-invalid", "The app's executable is missing.");
    const entitlements = await signedEntitlements(source, executableEntry, limits);
    refuseExpired(profile, now, "The app's");
    checkIdentity(info.bundleId, profile, entitlements);
    const app = { directory: appDirectory, teamId: profile.teamId };
    return {
        teamId: profile.teamId,
        bundleId: info.bundleId,
        name: info.name,
        version: info.version,
        build: info.build,
        minimumOS: info.minimumOS,
        supportedDevices: info.supportedDevices,
        signingMode: profile.signingMode,
        profileExpiresAt: profile.expiresAt,
        provisionedDevices: profile.devices,
        compatibility: compatibilityOf(entitlements, profile.signingMode),
        extensions: await readExtensions(source, entries, app, limits, now),
        signingCertificates: profile.certificates,
    };
}

/** `Payload/<Name>.app/`, which must be the only app at the top of Payload. */
function singleApp(entries: readonly ZipEntry[]): string {
    const apps = new Set<string>();
    for (const { name } of entries) {
        const match = /^Payload\/([^/]+\.app)\//.exec(name);
        if (match) apps.add(`Payload/${match[1]}/`);
    }
    if (apps.size !== 1) {
        throw new ServerError(
            "ipa.app-bundle",
            apps.size === 0
                ? "The IPA has no app in its Payload folder."
                : "The IPA contains more than one app.",
        );
    }
    return [...apps][0] ?? "";
}

async function signedEntitlements(
    source: RangeSource,
    entry: ZipEntry,
    limits: InspectionLimits,
): Promise<PlistDict> {
    let signature;
    try {
        const stream = await openEntry(source, entry, limits.ipaExecutableMaxBytes);
        signature = await readCodeSignature(stream, limits.ipaMetadataMaxBytes);
    } catch (error) {
        if (error instanceof RangeError) {
            throw new ServerError(
                "ipa.metadata-invalid",
                "The app's executable ends inside its headers or signature.",
            );
        }
        throw asArchiveError(error, entry);
    }
    if (signature.platforms.includes(iosSimulatorPlatform)) throw simulator();
    if (!signature.signed)
        throw new ServerError("ipa.unsigned", "The app's executable is not code signed.");
    if (!signature.entitlements) return new Map();
    const entitlements = parseOrRefuse(signature.entitlements, "The app's signed entitlements");
    if (!isDict(entitlements))
        throw new ServerError(
            "ipa.metadata-invalid",
            "The app's signed entitlements are not a dictionary.",
        );
    return entitlements;
}

/** The profile and the signature must both be for this team and this bundle identifier. */
function checkIdentity(
    bundleId: string,
    profile: ProvisioningProfile,
    entitlements: PlistDict,
): void {
    const expected = `${profile.applicationIdentifierPrefix}.${bundleId}`;
    const signed = stringAt(entitlements, "application-identifier");
    const signedTeam = stringAt(entitlements, "com.apple.developer.team-identifier");
    if (
        signed !== expected ||
        !profileCovers(profile.applicationIdentifier, expected) ||
        (signedTeam !== null && signedTeam !== profile.teamId)
    ) {
        throw new ServerError(
            "ipa.profile-mismatch",
            `The app is not signed as ${expected} with a profile for team ${profile.teamId}.`,
        );
    }
}

function simulator(): ServerError {
    return new ServerError(
        "ipa.simulator",
        "The app is built for the iOS simulator, not for devices.",
    );
}
