import type { ServerContext } from "../context";
import type { SigningMode } from "../ipa/inspection";
import { mayPublishTo, type Publisher, requirePublisher } from "../publishing/publisher";
import { type CurrentBuild, currentBuilds } from "./coverage";
import { type AppEligibility, loadAppEligibility } from "./eligibility";
import { enabledDevices, type HeldDevice, type MemberReference } from "./held-devices";
import { appRelease } from "./release";

export interface ProvisioningDevice {
    readonly id: string;
    readonly udid: string;
    readonly label: string;
    readonly member: MemberReference;
}

/** An app's current build and the enabled devices it does not cover yet. */
export interface AppProvisioning {
    readonly app: {
        readonly id: string;
        readonly teamId: string;
        readonly bundleId: string;
        readonly name: string;
    };
    readonly artifact: {
        readonly id: string;
        readonly version: string;
        readonly build: string;
        readonly sha256: string;
        readonly size: number;
        readonly signingMode: SigningMode;
        readonly profileExpiresAt: Date;
        /** The app extensions' bundle IDs; null for a build published before they were read. */
        readonly extensions: readonly string[] | null;
    };
    readonly missingDevices: readonly ProvisioningDevice[];
}

/**
 * The apps of the server's pkg team whose current, available build misses an enabled device of a
 * member who may download it, by name. Without an App Store Connect key nothing is missing.
 */
export async function listPendingReprovisions(
    context: ServerContext,
    publisher: Publisher,
): Promise<AppProvisioning[]> {
    requirePublisher(publisher);
    if (!context.apple) return [];
    const [builds, devices, eligibility] = await Promise.all([
        currentBuilds(context),
        enabledDevices(context),
        loadAppEligibility(context),
    ]);
    return builds
        .filter(build => mayPublishTo(publisher, build.appId))
        .map(build => appProvisioning(build, missingDevices(build, devices, eligibility)))
        .filter(provisioning => provisioning.missingDevices.length > 0);
}

/** One app's current, available build and the enabled devices it misses, if any. */
export async function getAppProvisioning(
    context: ServerContext,
    publisher: Publisher,
    appId: string,
): Promise<AppProvisioning> {
    requirePublisher(publisher);
    const { build } = await appRelease(context, publisher, appId);
    if (!context.apple || build.teamId !== context.config.public.pkgApp.teamId) {
        return appProvisioning(build, []);
    }
    const [devices, eligibility] = await Promise.all([
        enabledDevices(context),
        loadAppEligibility(context),
    ]);
    return appProvisioning(build, missingDevices(build, devices, eligibility));
}

function missingDevices(
    build: CurrentBuild,
    devices: readonly HeldDevice[],
    eligibility: AppEligibility,
): ProvisioningDevice[] {
    return devices
        .filter(device => !build.covered.has(device.udid.toUpperCase()))
        .filter(device => eligibility.mayDownload(device.member, build.appId))
        .map(({ id, udid, label, member }) => ({
            id,
            udid,
            label,
            member: { memberId: member.memberId, name: member.name, email: member.email },
        }));
}

function appProvisioning(
    build: CurrentBuild,
    missing: readonly ProvisioningDevice[],
): AppProvisioning {
    return {
        app: { id: build.appId, teamId: build.teamId, bundleId: build.bundleId, name: build.name },
        artifact: {
            id: build.artifactId,
            version: build.version,
            build: build.build,
            sha256: build.sha256,
            size: build.size,
            signingMode: build.signingMode,
            profileExpiresAt: build.profileExpiresAt,
            extensions: build.extensions?.map(extension => extension.bundleId) ?? null,
        },
        missingDevices: missing,
    };
}
