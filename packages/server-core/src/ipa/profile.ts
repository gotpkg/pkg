import { ServerError } from "../errors";
import { isDict, type PlistDict, type PlistValue, stringAt, stringsAt } from "../plist/plist";
import { certificateSerial } from "./certificate";
import type { SigningMode } from "./inspection";

export interface ProvisioningProfile {
    readonly teamId: string;
    readonly applicationIdentifierPrefix: string;
    /** May end in `*` for a wildcard profile. */
    readonly applicationIdentifier: string;
    readonly expiresAt: Date;
    readonly devices: string[];
    readonly signingMode: SigningMode;
    /**
     * Serial numbers (uppercase hexadecimal) of the certificates that may sign with it; null when
     * it lists none, or one the server cannot read.
     */
    readonly certificates: string[] | null;
}

function invalid(detail: string): ServerError {
    return new ServerError("ipa.metadata-invalid", `The provisioning profile ${detail}.`);
}

/**
 * The profile's team, app identifier, expiry, devices and certificates. Only development and ad
 * hoc profiles list devices without covering every device; enterprise and App Store profiles are
 * refused.
 */
export function readProfile(plist: PlistValue): ProvisioningProfile {
    if (!isDict(plist)) throw invalid("is not a dictionary");
    const teamId = stringsAt(plist, "TeamIdentifier")?.[0];
    const prefix = stringsAt(plist, "ApplicationIdentifierPrefix")?.[0] ?? teamId;
    const expiresAt = plist.get("ExpirationDate");
    const entitlements = plist.get("Entitlements");
    if (!teamId || !prefix) throw invalid("names no team");
    if (!(expiresAt instanceof Date)) throw invalid("has no expiration date");
    if (!isDict(entitlements)) throw invalid("has no entitlements");
    const applicationIdentifier = stringAt(entitlements, "application-identifier");
    if (!applicationIdentifier) throw invalid("has no application identifier");
    return {
        teamId,
        applicationIdentifierPrefix: prefix,
        applicationIdentifier,
        expiresAt,
        devices: provisionedDevices(plist),
        signingMode: entitlements.get("get-task-allow") === true ? "development" : "ad-hoc",
        certificates: developerCertificates(plist),
    };
}

function provisionedDevices(plist: PlistDict): string[] {
    if (plist.get("ProvisionsAllDevices") === true) {
        throw new ServerError(
            "ipa.profile-unsupported",
            "The app is signed with an enterprise profile. The server accepts development and ad hoc profiles, which list devices.",
        );
    }
    const devices = stringsAt(plist, "ProvisionedDevices");
    if (!devices || devices.length === 0) {
        throw new ServerError(
            "ipa.profile-unsupported",
            "The app is signed with an App Store profile. The server accepts development and ad hoc profiles, which list devices.",
        );
    }
    return devices;
}

function developerCertificates(plist: PlistDict): string[] | null {
    const certificates = plist.get("DeveloperCertificates");
    if (!Array.isArray(certificates) || certificates.length === 0) return null;
    const serials: string[] = [];
    for (const certificate of certificates) {
        const serial = certificate instanceof Uint8Array ? certificateSerial(certificate) : null;
        if (serial === null) return null;
        serials.push(serial);
    }
    return serials;
}

/** Whether a profile's application identifier, possibly a wildcard, covers the signed one. */
export function profileCovers(profileIdentifier: string, signedIdentifier: string): boolean {
    if (!profileIdentifier.endsWith("*")) return profileIdentifier === signedIdentifier;
    return signedIdentifier.startsWith(profileIdentifier.slice(0, -1));
}
