import type { ServerContext } from "../context";
import { ServerError } from "../errors";
import type { SigningMode } from "../ipa/inspection";
import { type AppleDeveloper, AppleDeveloperError, type AppleProfileType } from "../ports";
import { type Publisher, requirePublisher } from "../publishing/publisher";
import type { CurrentBuild } from "./coverage";
import { profileDevices, registeredBundleIds, signingCertificateIds } from "./profile-inputs";
import { artifactRelease } from "./release";

export interface GeneratedProfile {
    readonly bundleId: string;
    readonly name: string;
    readonly uuid: string;
    readonly expiresAt: Date;
    /** The signed .mobileprovision, base64. */
    readonly content: string;
}

export interface ProvisioningProfiles {
    readonly artifactId: string;
    readonly signingMode: SigningMode;
    /** The UDIDs every profile lists. */
    readonly devices: readonly string[];
    readonly profiles: readonly GeneratedProfile[];
}

const profileTypes: Record<SigningMode, AppleProfileType> = {
    development: "IOS_APP_DEVELOPMENT",
    "ad-hoc": "IOS_APP_ADHOC",
};

/**
 * Has App Store Connect generate a fresh pkg-managed profile for each bundle identifier of the
 * app's current, available build, for re-signing it on the operator's Mac. Earlier profiles of
 * exactly the same name are deleted first; no other profile is touched.
 */
export async function createProvisioningProfiles(
    context: ServerContext,
    publisher: Publisher,
    artifactId: string,
    request: { readonly bundleIds: readonly string[] },
): Promise<ProvisioningProfiles> {
    requirePublisher(publisher);
    const { apple } = context;
    if (!apple) {
        throw new ServerError(
            "provisioning.unconfigured",
            "The server has no App Store Connect key, so it cannot generate profiles.",
        );
    }
    const release = await artifactRelease(context, publisher, artifactId);
    const { build } = release;
    const managedTeam = context.config.public.pkgApp.teamId;
    if (build.teamId !== managedTeam) {
        throw new ServerError(
            "provisioning.team-mismatch",
            `${build.name} is signed by team ${build.teamId}; the App Store Connect key manages ${managedTeam}.`,
        );
    }
    for (const bundleId of request.bundleIds) requireBuildBundleId(build, bundleId);
    try {
        const bundleIdIds = await registeredBundleIds(apple, request.bundleIds);
        const certificateIds = await signingCertificateIds(context, apple, release);
        const devices = await profileDevices(context, apple, build);
        const profiles: GeneratedProfile[] = [];
        for (const [bundleId, bundleIdId] of bundleIdIds) {
            const ids = { bundleIdId, certificateIds, deviceIds: devices.appleIds };
            profiles.push(await replaceProfile(apple, build, bundleId, ids));
        }
        return { artifactId, signingMode: build.signingMode, devices: devices.udids, profiles };
    } catch (error) {
        throw error instanceof AppleDeveloperError ? appleProblem(error) : error;
    }
}

/**
 * The app's own identifier, or one of the build's extensions'. For a build published before the
 * server read its extensions, any identifier under the app's.
 */
function requireBuildBundleId(build: CurrentBuild, bundleId: string): void {
    const known =
        bundleId === build.bundleId ||
        (build.extensions === null
            ? bundleId.startsWith(`${build.bundleId}.`)
            : build.extensions.some(extension => extension.bundleId === bundleId));
    if (known) return;
    throw new ServerError(
        "provisioning.bundle-id-invalid",
        `${bundleId} is neither ${build.bundleId} nor one of its extensions' identifiers.`,
        { facts: { bundleId } },
    );
}

/** Deletes the team's profiles with exactly the pkg-managed name, then creates one with it. */
async function replaceProfile(
    apple: AppleDeveloper,
    build: CurrentBuild,
    bundleId: string,
    ids: {
        readonly bundleIdId: string;
        readonly certificateIds: readonly string[];
        readonly deviceIds: readonly string[];
    },
): Promise<GeneratedProfile> {
    const name = `pkg-managed ${build.signingMode} ${bundleId}`;
    for (const earlier of await apple.listProfiles(name)) await apple.deleteProfile(earlier.id);
    const profile = await apple.createProfile({
        name,
        profileType: profileTypes[build.signingMode],
        ...ids,
    });
    return {
        bundleId,
        name: profile.name,
        uuid: profile.uuid,
        expiresAt: profile.expirationDate,
        content: profile.content,
    };
}

function appleProblem(error: AppleDeveloperError): ServerError {
    const code =
        error.kind === "transient"
            ? "provisioning.apple-unavailable"
            : "provisioning.apple-refused";
    return new ServerError(code, error.message, { cause: error });
}
