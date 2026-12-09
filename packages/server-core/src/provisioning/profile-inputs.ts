import { sql } from "drizzle-orm";

import type { ServerContext } from "../context";
import { devices } from "../db/provisioning";
import { ServerError } from "../errors";
import type { SigningMode } from "../ipa/inspection";
import type { AppleDeveloper } from "../ports";
import type { CurrentBuild } from "./coverage";
import { loadAppEligibility } from "./eligibility";
import { enabledDevices } from "./held-devices";
import type { Release } from "./release";

const certificateKinds: Record<SigningMode, readonly string[]> = {
    development: ["DEVELOPMENT", "IOS_DEVELOPMENT"],
    "ad-hoc": ["DISTRIBUTION", "IOS_DISTRIBUTION"],
};

/** Serial numbers compare as numbers: case and leading zeros do not matter. */
const serial = (hex: string) => hex.toUpperCase().replace(/^0+(?=.)/, "");

/**
 * The team's unexpired certificates the build may be signed with: those its profile allows, or,
 * for a build published before the server read them, every one of the signing mode's kind.
 */
export async function signingCertificateIds(
    context: ServerContext,
    apple: AppleDeveloper,
    release: Release,
): Promise<string[]> {
    const now = context.clock.now();
    const allowed = release.signingCertificates && new Set(release.signingCertificates.map(serial));
    const kinds = certificateKinds[release.build.signingMode];
    const usable = (await apple.listCertificates()).filter(
        certificate =>
            certificate.expirationDate > now &&
            (allowed
                ? allowed.has(serial(certificate.serialNumber))
                : kinds.includes(certificate.certificateType)),
    );
    if (usable.length === 0) {
        throw new ServerError(
            "provisioning.certificate-unavailable",
            "The team has no unexpired certificate this build may be signed with.",
        );
    }
    return usable.map(certificate => certificate.id);
}

/** Apple's resource ID of each bundle identifier, which must be registered as an explicit App ID. */
export async function registeredBundleIds(
    apple: AppleDeveloper,
    bundleIds: readonly string[],
): Promise<Map<string, string>> {
    const registered = new Map<string, string>();
    for (const bundleId of bundleIds) {
        const found = await apple.findBundleId(bundleId);
        if (!found) {
            throw new ServerError(
                "provisioning.bundle-id-unregistered",
                `${bundleId} is not registered on the team as an explicit App ID.`,
                { facts: { bundleId } },
            );
        }
        registered.set(bundleId, found.id);
    }
    return registered;
}

export interface ProfileDevices {
    /** Uppercase UDIDs, sorted. */
    readonly udids: string[];
    /** Apple's resource IDs of the same devices, in the same order. */
    readonly appleIds: string[];
}

/**
 * The devices every profile lists, among those Apple enables: each enabled device of a member who
 * may download the app, and each device the build covers that no member removed.
 */
export async function profileDevices(
    context: ServerContext,
    apple: AppleDeveloper,
    build: CurrentBuild,
): Promise<ProfileDevices> {
    const [held, eligibility, removed, enabled] = await Promise.all([
        enabledDevices(context),
        loadAppEligibility(context),
        removedUdids(context),
        apple.listEnabledDevices(),
    ]);
    const wanted = new Set(
        held
            .filter(device => eligibility.mayDownload(device.member, build.appId))
            .map(device => device.udid),
    );
    for (const udid of build.covered) if (!removed.has(udid)) wanted.add(udid);
    const appleIds = new Map(enabled.map(device => [device.udid.toUpperCase(), device.id]));
    const listed = [...wanted].flatMap(udid => {
        const appleId = appleIds.get(udid.toUpperCase());
        return appleId === undefined ? [] : [{ udid: udid.toUpperCase(), appleId }];
    });
    listed.sort((a, b) => (a.udid < b.udid ? -1 : a.udid > b.udid ? 1 : 0));
    return {
        udids: listed.map(device => device.udid),
        appleIds: listed.map(device => device.appleId),
    };
}

/** UDIDs whose devices were all removed: a member or their removal took them out. */
async function removedUdids(context: ServerContext): Promise<Set<string>> {
    const rows = await context.persistence.db
        .select({ udid: devices.udid })
        .from(devices)
        .groupBy(devices.udid)
        .having(sql`sum(${devices.removedAt} is null) = 0`);
    return new Set(rows.map(row => row.udid.toUpperCase()));
}
