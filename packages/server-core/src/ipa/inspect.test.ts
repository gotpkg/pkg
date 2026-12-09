import { deflateRawSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import { defaultLimits } from "../config/limits";
import { isServerError, type ServerErrorCode } from "../errors";
import {
    buildFixtureIpa,
    executableName,
    type FixtureIpaOptions,
    fixtureEntitlements,
    fixtureIpaEntries,
    fixtureCertificateSerial,
    fixtureProfile,
} from "../testing/fixtures/ipa";
import { fixtureExecutable } from "../testing/fixtures/macho";
import { binaryPlist, xmlPlist } from "../testing/fixtures/plist";
import { buildZip, type FixtureEntry, memorySource } from "../testing/fixtures/zip";
import { inspectIpa } from "./inspect";

const now = new Date("2026-12-08T12:00:00Z");
const options: FixtureIpaOptions = {
    teamId: "ABCDE12345",
    bundleId: "com.example.boxie",
    name: "Boxie",
    version: "1.2",
    build: "1765000000",
    minimumOS: "17.0",
    profileExpiresAt: new Date("2027-06-01T00:00:00Z"),
    devices: ["00008110-0001", "00008110-0002"],
};
const app = "Payload/Boxie.app/";

function inspect(entries: FixtureEntry[], limits = defaultLimits) {
    return inspectIpa(memorySource(buildZip(entries)), limits, now);
}

function replace(entries: FixtureEntry[], name: string, entry: Partial<FixtureEntry> | null) {
    const others = entries.filter(candidate => candidate.name !== name);
    return entry === null ? others : [...others, { name, ...entry }];
}

async function refusal(
    entries: FixtureEntry[],
    limits = defaultLimits,
): Promise<ServerErrorCode | "accepted"> {
    try {
        await inspect(entries, limits);
        return "accepted";
    } catch (error) {
        if (isServerError(error)) return error.code;
        throw error;
    }
}

function signedWith(
    entitlements: Record<string, unknown>,
    extra: Partial<Parameters<typeof fixtureExecutable>[0]> = {},
) {
    return fixtureExecutable({ entitlements: xmlPlist(entitlements as never), ...extra });
}

describe("inspectIpa", () => {
    it("reads identity, release, signing and devices from the IPA itself", async () => {
        const inspected = await inspectIpa(
            memorySource(buildFixtureIpa(options)),
            defaultLimits,
            now,
        );
        expect(inspected).toEqual({
            teamId: "ABCDE12345",
            bundleId: "com.example.boxie",
            name: "Boxie",
            version: "1.2",
            build: "1765000000",
            minimumOS: "17.0",
            supportedDevices: ["iphone"],
            signingMode: "development",
            profileExpiresAt: new Date("2027-06-01T00:00:00Z"),
            provisionedDevices: ["00008110-0001", "00008110-0002"],
            compatibility: {
                icloudContainers: [],
                icloudEnvironment: null,
                apsEnvironment: null,
                appGroups: [],
                keychainAccessGroups: [],
                associatedDomains: [],
            },
            extensions: [],
            signingCertificates: [fixtureCertificateSerial],
        });
    });

    it("tells ad hoc signing from development signing", async () => {
        const inspected = await inspectIpa(
            memorySource(
                buildFixtureIpa({ ...options, signingMode: "ad-hoc", deviceFamilies: [1, 2] }),
            ),
            defaultLimits,
            now,
        );
        expect(inspected.signingMode).toBe("ad-hoc");
        expect(inspected.supportedDevices).toEqual(["iphone", "ipad"]);
    });

    it("collects the compatibility entitlements, sorted", async () => {
        const inspected = await inspectIpa(
            memorySource(
                buildFixtureIpa({
                    ...options,
                    entitlements: {
                        "com.apple.developer.icloud-container-identifiers": [
                            "iCloud.b",
                            "iCloud.a",
                        ],
                        "com.apple.developer.icloud-services": ["CloudKit"],
                        "aps-environment": "development",
                        "com.apple.security.application-groups": ["group.boxie"],
                        "keychain-access-groups": ["ABCDE12345.com.example.boxie"],
                        "com.apple.developer.associated-domains": ["applinks:boxie.example"],
                    },
                }),
            ),
            defaultLimits,
            now,
        );
        expect(inspected.compatibility).toEqual({
            icloudContainers: ["iCloud.a", "iCloud.b"],
            // Development signing without an explicit environment uses Development.
            icloudEnvironment: "Development",
            apsEnvironment: "development",
            appGroups: ["group.boxie"],
            keychainAccessGroups: ["ABCDE12345.com.example.boxie"],
            associatedDomains: ["applinks:boxie.example"],
        });
    });

    it("reads deflated entries and universal executables", async () => {
        const deflated = fixtureIpaEntries(options).map(entry =>
            entry.data && entry.data.length > 0
                ? { ...entry, deflated: new Uint8Array(deflateRawSync(entry.data)) }
                : entry,
        );
        const fat = replace(deflated, `${app}Boxie`, {
            data: signedWith(fixtureEntitlements(options), { fat: true, codeBytes: 50_000 }),
        });
        expect((await inspect(fat)).teamId).toBe("ABCDE12345");
    });

    it("reads only the metadata entries it needs", async () => {
        const entries = [
            ...fixtureIpaEntries(options),
            { name: `${app}Assets.car`, data: new Uint8Array(400_000) },
        ];
        const source = memorySource(buildZip(entries));
        await inspectIpa(source, defaultLimits, now);
        expect(source.reads.reduce((sum, range) => sum + range.length, 0)).toBeLessThan(100_000);
    });

    it("requires exactly one app in Payload", async () => {
        const entries = fixtureIpaEntries(options);
        expect(await refusal(entries.filter(entry => !entry.name.startsWith(app)))).toBe(
            "ipa.app-bundle",
        );
        expect(await refusal([...entries, { name: "Payload/Other.app/Info.plist" }])).toBe(
            "ipa.app-bundle",
        );
    });

    it("requires a valid Info.plist", async () => {
        const entries = fixtureIpaEntries(options);
        expect(await refusal(replace(entries, `${app}Info.plist`, null))).toBe(
            "ipa.metadata-invalid",
        );
        expect(
            await refusal(
                replace(entries, `${app}Info.plist`, {
                    data: binaryPlist({ CFBundleIdentifier: "x" }),
                }),
            ),
        ).toBe("ipa.metadata-invalid");
        const badVersion = buildFixtureIpa({ ...options, version: "1.0b2" });
        await expect(
            inspectIpa(memorySource(badVersion), defaultLimits, now),
        ).rejects.toMatchObject({
            code: "ipa.metadata-invalid",
        });
        expect(
            await refusal(
                replace(entries, `${app}Info.plist`, { data: new TextEncoder().encode("garbage") }),
            ),
        ).toBe("ipa.metadata-invalid");
    });

    it("refuses simulator builds", async () => {
        const entries = fixtureIpaEntries(options);
        const simulatorPlist = binaryPlist({
            CFBundleIdentifier: options.bundleId,
            CFBundleExecutable: "Boxie",
            CFBundleShortVersionString: "1.2",
            CFBundleVersion: "1",
            MinimumOSVersion: "17.0",
            CFBundleSupportedPlatforms: ["iPhoneSimulator"],
        });
        expect(await refusal(replace(entries, `${app}Info.plist`, { data: simulatorPlist }))).toBe(
            "ipa.simulator",
        );
        expect(
            await refusal(
                replace(entries, `${app}Boxie`, {
                    data: signedWith(fixtureEntitlements(options), { platform: 7 }),
                }),
            ),
        ).toBe("ipa.simulator");
    });

    it("refuses unsigned builds", async () => {
        const entries = fixtureIpaEntries(options);
        expect(await refusal(replace(entries, `${app}embedded.mobileprovision`, null))).toBe(
            "ipa.unsigned",
        );
        expect(
            await refusal(
                replace(entries, `${app}Boxie`, { data: signedWith({}, { signed: false }) }),
            ),
        ).toBe("ipa.unsigned");
    });

    it("refuses expired, enterprise and App Store profiles", async () => {
        const expired = buildFixtureIpa({
            ...options,
            profileExpiresAt: new Date("2026-12-01T00:00:00Z"),
        });
        await expect(inspectIpa(memorySource(expired), defaultLimits, now)).rejects.toMatchObject({
            code: "ipa.profile-expired",
        });
        const entries = fixtureIpaEntries(options);
        const enterprise = fixtureProfile(options, {
            ProvisionedDevices: undefined,
            ProvisionsAllDevices: true,
        });
        expect(
            await refusal(replace(entries, `${app}embedded.mobileprovision`, { data: enterprise })),
        ).toBe("ipa.profile-unsupported");
        const appStore = fixtureProfile(options, { ProvisionedDevices: undefined });
        expect(
            await refusal(replace(entries, `${app}embedded.mobileprovision`, { data: appStore })),
        ).toBe("ipa.profile-unsupported");
        expect(
            await refusal(
                replace(entries, `${app}embedded.mobileprovision`, {
                    data: new TextEncoder().encode("<plist/>"),
                }),
            ),
        ).toBe("ipa.metadata-invalid");
    });

    it("refuses a profile or signature for another team or app", async () => {
        const entries = fixtureIpaEntries(options);
        const otherTeam = signedWith({
            ...fixtureEntitlements(options),
            "application-identifier": "ZZZZZ99999.com.example.boxie",
        });
        expect(await refusal(replace(entries, `${app}Boxie`, { data: otherTeam }))).toBe(
            "ipa.profile-mismatch",
        );
        const otherApp = fixtureProfile({ ...options, bundleId: "com.example.other" });
        expect(
            await refusal(replace(entries, `${app}embedded.mobileprovision`, { data: otherApp })),
        ).toBe("ipa.profile-mismatch");
        const wildcard = fixtureProfile(options, {
            Entitlements: { "application-identifier": "ABCDE12345.*", "get-task-allow": true },
        });
        expect(
            await refusal(replace(entries, `${app}embedded.mobileprovision`, { data: wildcard })),
        ).toBe("accepted");
    });

    it("refuses metadata larger than its bound", async () => {
        const limits = { ...defaultLimits, ipaMetadataMaxBytes: 200 };
        expect(await refusal(fixtureIpaEntries(options), limits)).toBe("ipa.limits-exceeded");
    });

    it("names the executable after CFBundleExecutable", () => {
        expect(executableName("My App")).toBe("MyApp");
    });
});
