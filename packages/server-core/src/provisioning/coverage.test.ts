import { describe, expect, it } from "vitest";

import { testContext } from "../../test/context";
import { seedMember } from "../../test/members";
import { asPublisher, boxie, publishFixture } from "../../test/publishing";
import { setAppGroups } from "../access/app-groups";
import { loadAppAccess } from "../access/rule";
import { withdrawArtifact } from "../catalog/administration";
import { coveredDevices, currentBuilds, missingApps } from "./coverage";
import { normalizeUdid } from "./udid";

const SAM_IPHONE = "00008110-000A1B2C3D4E5F60";
const OTHER = "00008120-0011223344556677";

describe("normalizeUdid", () => {
    it("accepts both UDID forms, trimmed and uppercased", () => {
        expect(normalizeUdid(" 00008110-000a1b2c3d4e5f60 ")).toBe(SAM_IPHONE);
        expect(normalizeUdid("0123456789abcdef0123456789abcdef01234567")).toBe(
            "0123456789ABCDEF0123456789ABCDEF01234567",
        );
    });

    it("refuses anything else", () => {
        for (const value of [
            "",
            "00008110000A1B2C3D4E5F60",
            "00008110-000A1B2C3D4E5F6",
            "g".repeat(40),
        ]) {
            expect(normalizeUdid(value)).toBeNull();
        }
    });
});

describe("coveredDevices", () => {
    it("is what the app's profile and every extension's profile all list, without regard to case", () => {
        const covered = coveredDevices({
            provisionedDevices: [SAM_IPHONE.toLowerCase(), OTHER],
            extensions: [
                {
                    bundleId: "com.example.boxie.widgets",
                    provisionedDevices: [SAM_IPHONE],
                    profileExpiresAt: "",
                },
            ],
        });
        expect([...covered]).toEqual([SAM_IPHONE]);
    });

    it("is the app's own profile for a build published before extensions were read", () => {
        expect([...coveredDevices({ provisionedDevices: [OTHER], extensions: null })]).toEqual([
            OTHER,
        ]);
    });
});

describe("missingApps", () => {
    it("lists the pkg team's current, available builds that do not cover an enabled device", async () => {
        const context = await testContext();
        const admin = await seedMember(context, "admin@example.com", "administrator");
        const sam = await seedMember(context, "sam@example.com");
        const publisher = asPublisher(admin);
        const pkgTeam = context.config.public.pkgApp.teamId;
        const covering = await publishFixture(context, publisher, {
            ...boxie,
            teamId: pkgTeam,
            devices: [SAM_IPHONE],
        });
        const missing = await publishFixture(context, publisher, {
            teamId: pkgTeam,
            bundleId: "com.example.notes",
            name: "Notes",
            devices: [OTHER],
        });
        await publishFixture(context, publisher, {
            teamId: "OTHERTEAM1",
            bundleId: "com.example.elsewhere",
            name: "Elsewhere",
            devices: [OTHER],
        });
        const withdrawn = await publishFixture(context, publisher, {
            teamId: pkgTeam,
            bundleId: "com.example.gone",
            name: "Gone",
            devices: [OTHER],
        });
        await withdrawArtifact(context, admin, withdrawn.artifact.id);

        const builds = await currentBuilds(context);
        const access = await loadAppAccess(context);
        const apps = missingApps({ udid: SAM_IPHONE, member: sam }, builds, access);

        expect(apps.map(app => app.name)).toEqual(["Notes"]);
        expect(apps[0]).toMatchObject({
            appId: missing.app.id,
            bundleId: "com.example.notes",
            artifactId: missing.artifact.id,
            version: "1.0",
            build: "100",
        });
        expect(builds.find(build => build.appId === covering.app.id)?.covered.has(SAM_IPHONE)).toBe(
            true,
        );
    });

    it("leaves out the apps the device's member may not download", async () => {
        const context = await testContext();
        const admin = await seedMember(context, "admin@example.com", "administrator");
        const sam = await seedMember(context, "sam@example.com");
        const pkgTeam = context.config.public.pkgApp.teamId;
        const diary = await publishFixture(context, asPublisher(admin), {
            teamId: pkgTeam,
            bundleId: "com.example.diary",
            name: "Diary",
            devices: [OTHER],
        });
        await setAppGroups(context, admin, diary.app.id, []);

        const builds = await currentBuilds(context);
        const access = await loadAppAccess(context);
        expect(missingApps({ udid: SAM_IPHONE, member: sam }, builds, access)).toEqual([]);
        expect(
            missingApps({ udid: SAM_IPHONE, member: admin }, builds, access).map(app => app.name),
        ).toEqual(["Diary"]);
    });
});
