import { signedDataEnvelope } from "./cms";
import { fixtureExecutable } from "./macho";
import { binaryPlist, type FixtureValue, xmlPlist } from "./plist";
import { buildZip, type FixtureEntry } from "./zip";

export interface FixtureIpaOptions {
    readonly teamId: string;
    readonly bundleId: string;
    readonly name: string;
    readonly version: string;
    readonly build: string;
    /** Default 17.0. */
    readonly minimumOS?: string;
    /** Default a year from now. */
    readonly profileExpiresAt?: Date;
    /** Default one made-up device. */
    readonly devices?: string[];
    /** Default development. */
    readonly signingMode?: "development" | "ad-hoc";
    /** Signed entitlements besides application-identifier, team-identifier and get-task-allow. */
    readonly entitlements?: Record<string, FixtureValue>;
    /** UIDeviceFamily: 1 iPhone, 2 iPad. Default [1]. */
    readonly deviceFamilies?: number[];
}

const year = 365 * 24 * 60 * 60 * 1000;

/**
 * A tiny IPA that passes the server's inspection: a development- or ad-hoc-signed app as Xcode
 * exports one, but with stand-in code and no real signatures. Stored without compression.
 */
export function buildFixtureIpa(options: FixtureIpaOptions): Uint8Array {
    return buildZip(fixtureIpaEntries(options));
}

/** The entries of {@link buildFixtureIpa}, for tests that alter or add some. */
export function fixtureIpaEntries(options: FixtureIpaOptions): FixtureEntry[] {
    const app = `Payload/${options.name}.app/`;
    const executable = executableName(options.name);
    return [
        { name: "Payload/" },
        { name: app },
        { name: `${app}Info.plist`, data: fixtureInfoPlist(options) },
        { name: `${app}embedded.mobileprovision`, data: fixtureProfile(options) },
        {
            name: `${app}${executable}`,
            data: fixtureExecutable({ entitlements: xmlPlist(fixtureEntitlements(options)) }),
        },
        { name: `${app}_CodeSignature/CodeResources`, data: xmlPlist({ files: {} }) },
    ];
}

export function executableName(name: string): string {
    return name.replace(/[^A-Za-z0-9]/g, "") || "App";
}

/** Info.plist in the binary format Xcode writes into builds. */
export function fixtureInfoPlist(options: FixtureIpaOptions): Uint8Array {
    return binaryPlist({
        CFBundleIdentifier: options.bundleId,
        CFBundleName: options.name,
        CFBundleDisplayName: options.name,
        CFBundleExecutable: executableName(options.name),
        CFBundleShortVersionString: options.version,
        CFBundleVersion: options.build,
        CFBundlePackageType: "APPL",
        CFBundleSupportedPlatforms: ["iPhoneOS"],
        DTPlatformName: "iphoneos",
        MinimumOSVersion: options.minimumOS ?? "17.0",
        UIDeviceFamily: options.deviceFamilies ?? [1],
    });
}

/** The entitlements the executable is signed with. */
export function fixtureEntitlements(options: FixtureIpaOptions): Record<string, FixtureValue> {
    return {
        "application-identifier": `${options.teamId}.${options.bundleId}`,
        "com.apple.developer.team-identifier": options.teamId,
        "get-task-allow": (options.signingMode ?? "development") === "development",
        ...options.entitlements,
    };
}

/** embedded.mobileprovision: the profile's XML plist in a CMS envelope. */
export function fixtureProfile(
    options: FixtureIpaOptions,
    /** Replace profile keys; undefined removes one. */
    overrides: Record<string, FixtureValue | undefined> = {},
): Uint8Array {
    const expiresAt = options.profileExpiresAt ?? new Date(Date.now() + year);
    const profile: Record<string, FixtureValue> = {
        AppIDName: options.name,
        ApplicationIdentifierPrefix: [options.teamId],
        CreationDate: new Date(expiresAt.getTime() - year),
        Platform: ["iOS"],
        DeveloperCertificates: [new Uint8Array(16)],
        Entitlements: {
            "application-identifier": `${options.teamId}.${options.bundleId}`,
            "com.apple.developer.team-identifier": options.teamId,
            "get-task-allow": (options.signingMode ?? "development") === "development",
            "keychain-access-groups": [`${options.teamId}.*`],
        },
        ExpirationDate: new Date(Math.floor(expiresAt.getTime() / 1000) * 1000),
        Name: `${options.name} Profile`,
        ProvisionedDevices: options.devices ?? ["00008110-000A1B2C3D4E5F6A"],
        TeamIdentifier: [options.teamId],
        TeamName: "Fixture Team",
        TimeToLive: 365,
        UUID: "00000000-0000-0000-0000-000000000000",
        Version: 1,
    };
    for (const [key, value] of Object.entries(overrides)) {
        if (value === undefined) delete profile[key];
        else profile[key] = value;
    }
    return signedDataEnvelope(xmlPlist(profile));
}
