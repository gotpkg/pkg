import { fixtureCertificate, signedDataEnvelope } from "./cms";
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
    /** App extensions, each signed with its own profile. Default none. */
    readonly extensions?: readonly FixtureExtension[];
    /** Serial numbers (hexadecimal) of the profile's developer certificates. Default one. */
    readonly certificateSerials?: readonly string[];
    /** CFBundleURLTypes: each entry's CFBundleURLSchemes. Default none, and no CFBundleURLTypes key. */
    readonly urlSchemes?: readonly (readonly string[])[];
}

/** An app extension; what it leaves out it takes from the app. */
export interface FixtureExtension {
    readonly bundleId: string;
    /** The .appex folder's name. Default the bundle identifier's last component. */
    readonly name?: string;
    /** Where in the app it lies. Default PlugIns. */
    readonly folder?: "PlugIns" | "Extensions";
    readonly teamId?: string;
    readonly devices?: string[];
    readonly profileExpiresAt?: Date;
    /** Its executable's signed entitlements besides its identity. Default none. */
    readonly entitlements?: Record<string, FixtureValue>;
}

export const fixtureCertificateSerial = "9A1B2C3D4E5F6071";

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
    const resolved = {
        ...options,
        profileExpiresAt: options.profileExpiresAt ?? new Date(Date.now() + year),
    };
    const app = `Payload/${options.name}.app/`;
    return [
        { name: "Payload/" },
        ...bundleEntries(app, resolved, fixtureInfoPlist(resolved)),
        { name: `${app}_CodeSignature/CodeResources`, data: xmlPlist({ files: {} }) },
        ...(options.extensions ?? []).flatMap(extension =>
            extensionEntries(app, resolved, extension),
        ),
    ];
}

function bundleEntries(folder: string, options: FixtureIpaOptions, info: Uint8Array) {
    return [
        { name: folder },
        { name: `${folder}Info.plist`, data: info },
        { name: `${folder}embedded.mobileprovision`, data: fixtureProfile(options) },
        {
            name: `${folder}${executableName(options.name)}`,
            data: fixtureExecutable({ entitlements: xmlPlist(fixtureEntitlements(options)) }),
        },
    ];
}

function extensionEntries(
    app: string,
    options: FixtureIpaOptions,
    extension: FixtureExtension,
): FixtureEntry[] {
    const name = extension.name ?? extension.bundleId.split(".").at(-1) ?? "Extension";
    const signed: FixtureIpaOptions = {
        ...options,
        name,
        bundleId: extension.bundleId,
        teamId: extension.teamId ?? options.teamId,
        devices: extension.devices ?? options.devices,
        profileExpiresAt: extension.profileExpiresAt ?? options.profileExpiresAt,
        entitlements: extension.entitlements ?? {},
    };
    const info = binaryPlist({
        CFBundleIdentifier: extension.bundleId,
        CFBundleExecutable: executableName(name),
        CFBundlePackageType: "XPC!",
        CFBundleShortVersionString: options.version,
        CFBundleVersion: options.build,
        NSExtension: { NSExtensionPointIdentifier: "com.apple.usernotifications.service" },
    });
    return bundleEntries(`${app}${extension.folder ?? "PlugIns"}/${name}.appex/`, signed, info);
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
        ...(options.urlSchemes === undefined
            ? {}
            : {
                  CFBundleURLTypes: options.urlSchemes.map(schemes => ({
                      CFBundleURLName: options.bundleId,
                      CFBundleURLSchemes: [...schemes],
                  })),
              }),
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
        DeveloperCertificates: (options.certificateSerials ?? [fixtureCertificateSerial]).map(
            fixtureCertificate,
        ),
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
