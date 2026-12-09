import { describe, expect, it } from "vitest";

import { defaultLimits } from "../config/limits";
import { isServerError, type ServerErrorCode } from "../errors";
import {
    buildFixtureIpa,
    type FixtureIpaOptions,
    fixtureIpaEntries,
    fixtureProfile,
} from "../testing/fixtures/ipa";
import { binaryPlist, type FixtureValue } from "../testing/fixtures/plist";
import { buildZip, type FixtureEntry, memorySource } from "../testing/fixtures/zip";
import { inspectIpa } from "./inspect";

const now = new Date("2026-12-08T12:00:00Z");
const expiresAt = new Date("2027-06-01T00:00:00Z");
const options: FixtureIpaOptions = {
    teamId: "ABCDE12345",
    bundleId: "com.example.boxie",
    name: "Boxie",
    version: "1.2",
    build: "7",
    profileExpiresAt: expiresAt,
    devices: ["00008110-0001", "00008110-0002"],
};
const notificationService = "Payload/Boxie.app/PlugIns/NotificationService.appex/";

function inspect(fixture: Partial<FixtureIpaOptions>) {
    return inspectIpa(
        memorySource(buildFixtureIpa({ ...options, ...fixture })),
        defaultLimits,
        now,
    );
}

async function refusal(entries: FixtureEntry[]): Promise<ServerErrorCode | "accepted"> {
    try {
        await inspectIpa(memorySource(buildZip(entries)), defaultLimits, now);
        return "accepted";
    } catch (error) {
        if (isServerError(error)) return error.code;
        throw error;
    }
}

function withExtensionEntry(name: string, entry: Partial<FixtureEntry> | null) {
    const entries = fixtureIpaEntries({
        ...options,
        extensions: [{ bundleId: "com.example.boxie.NotificationService" }],
    });
    const others = entries.filter(candidate => candidate.name !== `${notificationService}${name}`);
    return entry === null
        ? others
        : [...others, { name: `${notificationService}${name}`, ...entry }];
}

describe("inspectIpa with app extensions", () => {
    it("reads each extension's bundle identifier and profile from PlugIns and Extensions", async () => {
        const inspected = await inspect({
            extensions: [
                {
                    bundleId: "com.example.boxie.Widgets",
                    folder: "Extensions",
                    devices: ["00008110-0001"],
                    profileExpiresAt: new Date("2027-03-01T00:00:00Z"),
                },
                { bundleId: "com.example.boxie.NotificationService" },
            ],
        });
        expect(inspected.extensions).toEqual([
            {
                bundleId: "com.example.boxie.NotificationService",
                provisionedDevices: ["00008110-0001", "00008110-0002"],
                profileExpiresAt: expiresAt,
            },
            {
                bundleId: "com.example.boxie.Widgets",
                provisionedDevices: ["00008110-0001"],
                profileExpiresAt: new Date("2027-03-01T00:00:00Z"),
            },
        ]);
    });

    it("reads the serial numbers of the certificates the app's profile allows", async () => {
        const inspected = await inspect({ certificateSerials: ["0A1B2C", "F00D"] });
        expect(inspected.signingCertificates).toEqual(["0A1B2C", "F00D"]);
    });

    it("records no certificates when the profile lists none or one that is not a certificate", async () => {
        const withCertificates = (certificates: FixtureValue | undefined) =>
            fixtureIpaEntries(options).map(entry =>
                entry.name.endsWith("Boxie.app/embedded.mobileprovision")
                    ? {
                          ...entry,
                          data: fixtureProfile(options, { DeveloperCertificates: certificates }),
                      }
                    : entry,
            );
        for (const certificates of [[new Uint8Array(16)], ["text"], [], undefined]) {
            const source = memorySource(buildZip(withCertificates(certificates)));
            const inspected = await inspectIpa(source, defaultLimits, now);
            expect(inspected.signingCertificates).toBeNull();
        }
    });

    it("refuses an extension whose profile expired", async () => {
        await expect(
            inspect({
                extensions: [
                    {
                        bundleId: "com.example.boxie.NotificationService",
                        profileExpiresAt: new Date("2026-12-01T00:00:00Z"),
                    },
                ],
            }),
        ).rejects.toMatchObject({ code: "ipa.profile-expired" });
    });

    it("refuses an extension signed for another team or app", async () => {
        await expect(
            inspect({
                extensions: [
                    { bundleId: "com.example.boxie.NotificationService", teamId: "ZZZZZ99999" },
                ],
            }),
        ).rejects.toMatchObject({ code: "ipa.profile-mismatch" });
        const otherApp = fixtureProfile({ ...options, bundleId: "com.example.other" });
        expect(
            await refusal(withExtensionEntry("embedded.mobileprovision", { data: otherApp })),
        ).toBe("ipa.profile-mismatch");
    });

    it("refuses an extension with an enterprise or App Store profile, or none", async () => {
        const extension = { ...options, bundleId: "com.example.boxie.NotificationService" };
        const enterprise = fixtureProfile(extension, {
            ProvisionedDevices: undefined,
            ProvisionsAllDevices: true,
        });
        expect(
            await refusal(withExtensionEntry("embedded.mobileprovision", { data: enterprise })),
        ).toBe("ipa.profile-unsupported");
        expect(await refusal(withExtensionEntry("embedded.mobileprovision", null))).toBe(
            "ipa.unsigned",
        );
    });

    it("refuses an extension without a bundle identifier", async () => {
        expect(await refusal(withExtensionEntry("Info.plist", null))).toBe("ipa.metadata-invalid");
        expect(
            await refusal(
                withExtensionEntry("Info.plist", {
                    data: binaryPlist({ CFBundleExecutable: "X" }),
                }),
            ),
        ).toBe("ipa.metadata-invalid");
    });
});
