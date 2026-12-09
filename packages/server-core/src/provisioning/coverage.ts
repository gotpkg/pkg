import { and, asc, eq, gt, isNull } from "drizzle-orm";

import type { ServerContext } from "../context";
import { apps, artifacts, type ExtensionProfile } from "../db/catalog";
import type { SigningMode } from "../ipa/inspection";
import type { AppEligibility, EligibleMember } from "./eligibility";

/** An app's current, available build, with the devices it covers. */
export interface CurrentBuild {
    readonly appId: string;
    readonly teamId: string;
    readonly bundleId: string;
    readonly name: string;
    readonly artifactId: string;
    readonly version: string;
    readonly build: string;
    readonly sha256: string;
    readonly size: number;
    readonly signingMode: SigningMode;
    readonly profileExpiresAt: Date;
    readonly provisionedDevices: readonly string[];
    readonly extensions: readonly ExtensionProfile[] | null;
    /** Uppercase UDIDs every embedded profile lists. */
    readonly covered: ReadonlySet<string>;
}

export interface MissingApp {
    readonly appId: string;
    readonly name: string;
    readonly bundleId: string;
    readonly artifactId: string;
    readonly version: string;
    readonly build: string;
}

/**
 * The UDIDs (uppercase) a build covers: those the app's profile lists that every extension's
 * profile lists too. A build published before extensions were read counts its app's profile only.
 */
export function coveredDevices(build: {
    readonly provisionedDevices: readonly string[];
    readonly extensions: readonly ExtensionProfile[] | null;
}): Set<string> {
    const upper = (udids: readonly string[]) => new Set(udids.map(udid => udid.toUpperCase()));
    const extensionSets = (build.extensions ?? []).map(extension =>
        upper(extension.provisionedDevices),
    );
    return new Set(
        [...upper(build.provisionedDevices)].filter(udid =>
            extensionSets.every(set => set.has(udid)),
        ),
    );
}

/**
 * The current, available builds of the apps signed by the server's pkg team, whose devices the
 * App Store Connect key manages, by app name.
 */
export async function currentBuilds(context: ServerContext): Promise<CurrentBuild[]> {
    const rows = await context.persistence.db
        .select({ app: apps, artifact: artifacts })
        .from(apps)
        .innerJoin(artifacts, eq(artifacts.id, apps.currentArtifactId))
        .where(
            and(
                eq(apps.teamId, context.config.public.pkgApp.teamId),
                isNull(artifacts.withdrawnAt),
                gt(artifacts.profileExpiresAt, context.clock.now()),
            ),
        )
        .orderBy(asc(apps.name), asc(apps.id));
    return rows.map(({ app, artifact }) => ({
        appId: app.id,
        teamId: app.teamId,
        bundleId: app.bundleId,
        name: app.name,
        artifactId: artifact.id,
        version: artifact.version,
        build: artifact.build,
        sha256: artifact.sha256,
        size: artifact.size,
        signingMode: artifact.signingMode,
        profileExpiresAt: artifact.profileExpiresAt,
        provisionedDevices: artifact.provisionedDevices,
        extensions: artifact.extensions,
        covered: coveredDevices(artifact),
    }));
}

/** The pkg app's current build among `builds`, or null when there is none. */
export function pkgBuild(
    context: ServerContext,
    builds: readonly CurrentBuild[],
): CurrentBuild | null {
    const { bundleId } = context.config.public.pkgApp;
    return builds.find(build => build.bundleId === bundleId) ?? null;
}

/** The builds among `builds` the device's member may download that do not cover the device. */
export function missingApps(
    device: { readonly udid: string; readonly member: EligibleMember },
    builds: readonly CurrentBuild[],
    eligibility: AppEligibility,
): MissingApp[] {
    const udid = device.udid.toUpperCase();
    return builds
        .filter(build => !build.covered.has(udid))
        .filter(build => eligibility.mayDownload(device.member, build.appId))
        .map(build => ({
            appId: build.appId,
            name: build.name,
            bundleId: build.bundleId,
            artifactId: build.artifactId,
            version: build.version,
            build: build.build,
        }));
}
