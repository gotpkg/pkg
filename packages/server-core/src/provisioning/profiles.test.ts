import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { testContext } from "../../test/context";
import { seedDevice } from "../../test/enrolled-devices";
import { seedMember } from "../../test/members";
import { asPublisher, publishFixture } from "../../test/publishing";
import { artifacts } from "../db/catalog";
import { AppleDeveloperError } from "../ports";
import { createProvisioningProfiles } from "./profiles";

const SAM_PHONE = "00008110-0000000000000001";
const KIM_PHONE = "00008110-0000000000000002";
const XCODE_PHONE = "00008110-0000000000000003";
const REMOVED_PHONE = "00008110-0000000000000004";
const DISABLED_PHONE = "00008110-0000000000000005";
const APP = "com.example.boxie";
const WIDGET = "com.example.boxie.widget";
const year = 365 * 24 * 60 * 60 * 1000;

async function generating(signingMode: "development" | "ad-hoc" = "development") {
    const context = await testContext({ uploadPartBytes: 4096 });
    const admin = await seedMember(context, "admin@example.com", "administrator");
    const sam = await seedMember(context, "sam@example.com");
    const kim = await seedMember(context, "kim@example.com");
    await seedDevice(context, sam, { udid: SAM_PHONE, state: "enabled" });
    await seedDevice(context, kim, { udid: KIM_PHONE, state: "enabled" });
    await seedDevice(context, kim, { udid: REMOVED_PHONE, state: "enabled", removed: true });
    const { apple } = context;
    const appleIds = new Map(
        [SAM_PHONE, KIM_PHONE, XCODE_PHONE, REMOVED_PHONE].map(udid => [
            udid,
            apple.addDevice(udid).id,
        ]),
    );
    apple.addDevice(DISABLED_PHONE, "DISABLED");
    apple.bundleIds.set(APP, "BND_APP");
    apple.bundleIds.set(WIDGET, "BND_WIDGET");
    const later = new Date(context.clock.now().getTime() + year);
    const earlier = new Date(context.clock.now().getTime() - 1);
    apple.certificates.push(
        {
            id: "CER_DEV",
            serialNumber: "0A1B",
            certificateType: "DEVELOPMENT",
            expirationDate: later,
        },
        {
            id: "CER_OLD",
            serialNumber: "0C",
            certificateType: "IOS_DEVELOPMENT",
            expirationDate: earlier,
        },
        {
            id: "CER_DIST",
            serialNumber: "0D",
            certificateType: "DISTRIBUTION",
            expirationDate: later,
        },
    );
    const publisher = asPublisher(admin);
    const covered = [KIM_PHONE, XCODE_PHONE.toLowerCase(), REMOVED_PHONE, DISABLED_PHONE];
    const boxie = await publishFixture(context, publisher, {
        teamId: "PKGTEAM123",
        signingMode,
        devices: covered,
        extensions: [{ bundleId: WIDGET, devices: covered }],
    });
    await context.persistence.db
        .update(artifacts)
        .set({ signingCertificates: null })
        .where(eq(artifacts.id, boxie.artifact.id));
    return { context, admin, publisher, boxie, appleIds };
}

describe("createProvisioningProfiles", () => {
    it("generates a profile per bundle ID for enabled devices and the build's devices Apple still enables", async () => {
        const { context, publisher, boxie, appleIds } = await generating();

        const generated = await createProvisioningProfiles(context, publisher, boxie.artifact.id, {
            bundleIds: [APP, WIDGET],
        });

        const devices = [SAM_PHONE, KIM_PHONE, XCODE_PHONE].sort();
        expect(generated).toMatchObject({
            artifactId: boxie.artifact.id,
            signingMode: "development",
            devices,
        });
        expect(generated.profiles.map(profile => [profile.bundleId, profile.name])).toEqual([
            [APP, `pkg-managed development ${APP}`],
            [WIDGET, `pkg-managed development ${WIDGET}`],
        ]);
        expect(generated.profiles[0]).toMatchObject({
            uuid: expect.any(String),
            expiresAt: context.apple.profileExpiration,
            content: expect.any(String),
        });
        const created = [...context.apple.profiles.values()];
        expect(created.map(({ id: _id, ...profile }) => profile)).toEqual(
            [
                ["BND_APP", APP],
                ["BND_WIDGET", WIDGET],
            ].map(([bundleIdId, bundleId]) => ({
                name: `pkg-managed development ${bundleId}`,
                profileType: "IOS_APP_DEVELOPMENT",
                bundleIdId,
                certificateIds: ["CER_DEV"],
                deviceIds: devices.map(udid => appleIds.get(udid)),
            })),
        );
    });

    it("replaces earlier profiles of exactly the pkg-managed name and leaves other profiles alone", async () => {
        const { context, publisher, boxie } = await generating();
        const stored = { profileType: "IOS_APP_DEVELOPMENT" as const, bundleIdId: "BND_APP" };
        const keep = { certificateIds: [], deviceIds: [] };
        context.apple.profiles.set("PRF_OLD", {
            id: "PRF_OLD",
            name: `pkg-managed development ${APP}`,
            ...stored,
            ...keep,
        });
        context.apple.profiles.set("PRF_XCODE", {
            id: "PRF_XCODE",
            name: `iOS Team Provisioning Profile: ${APP}`,
            ...stored,
            ...keep,
        });

        await createProvisioningProfiles(context, publisher, boxie.artifact.id, {
            bundleIds: [APP],
        });

        const names = [...context.apple.profiles.entries()].map(([id, profile]) => [
            id,
            profile.name,
        ]);
        expect(names).toContainEqual(["PRF_XCODE", `iOS Team Provisioning Profile: ${APP}`]);
        expect(context.apple.profiles.has("PRF_OLD")).toBe(false);
        expect(names.filter(([, name]) => name === `pkg-managed development ${APP}`)).toHaveLength(
            1,
        );
    });

    it("gives an ad hoc build an ad hoc profile with its distribution certificates", async () => {
        const { context, publisher, boxie } = await generating("ad-hoc");

        const generated = await createProvisioningProfiles(context, publisher, boxie.artifact.id, {
            bundleIds: [APP],
        });

        expect(generated.profiles[0]?.name).toBe(`pkg-managed ad-hoc ${APP}`);
        expect([...context.apple.profiles.values()][0]).toMatchObject({
            profileType: "IOS_APP_ADHOC",
            certificateIds: ["CER_DIST"],
        });
    });

    it("uses only the unexpired certificates the build's profile allows when they are known", async () => {
        const { context, publisher, boxie } = await generating();
        await context.persistence.db
            .update(artifacts)
            .set({ signingCertificates: ["A1B", "0C"] })
            .where(eq(artifacts.id, boxie.artifact.id));
        context.apple.certificates[0] = {
            ...context.apple.certificates[0]!,
            serialNumber: "0a1b",
        };

        await createProvisioningProfiles(context, publisher, boxie.artifact.id, {
            bundleIds: [APP],
        });

        expect([...context.apple.profiles.values()][0]?.certificateIds).toEqual(["CER_DEV"]);
    });

    it("refuses when no certificate the build allows is left on the team", async () => {
        const { context, publisher, boxie } = await generating();
        await context.persistence.db
            .update(artifacts)
            .set({ signingCertificates: ["0C"] })
            .where(eq(artifacts.id, boxie.artifact.id));

        await expect(
            createProvisioningProfiles(context, publisher, boxie.artifact.id, { bundleIds: [APP] }),
        ).rejects.toMatchObject({ code: "provisioning.certificate-unavailable" });
        expect(context.apple.profiles.size).toBe(0);
    });

    it("refuses on a server without an App Store Connect key", async () => {
        const { context, publisher, boxie } = await generating();

        await expect(
            createProvisioningProfiles({ ...context, apple: null }, publisher, boxie.artifact.id, {
                bundleIds: [APP],
            }),
        ).rejects.toMatchObject({ code: "provisioning.unconfigured" });
    });

    it("refuses an unknown build, a build that is no longer current, and an app outside the credential's scope", async () => {
        const { context, publisher, boxie } = await generating();
        await publishFixture(
            context,
            publisher,
            { teamId: "PKGTEAM123", version: "1.1", build: "101", devices: [KIM_PHONE] },
            { expectedCurrentArtifactId: boxie.artifact.id },
        );
        const request = { bundleIds: [APP] };

        await expect(
            createProvisioningProfiles(context, publisher, "art_unknown", request),
        ).rejects.toMatchObject({ code: "artifact.not-found" });
        await expect(
            createProvisioningProfiles(context, publisher, boxie.artifact.id, request),
        ).rejects.toMatchObject({ code: "artifact.not-current" });
        const scoped = {
            kind: "automation" as const,
            credential: { id: "aut_test", appIds: ["app_other"], createdBy: "mem_admin" },
        };
        await expect(
            createProvisioningProfiles(context, scoped, boxie.artifact.id, request),
        ).rejects.toMatchObject({ code: "publication.app-not-in-scope" });
    });

    it("refuses an app of a team other than the server's pkg team", async () => {
        const { context, publisher } = await generating();
        const other = await publishFixture(context, publisher, { devices: [KIM_PHONE] });

        await expect(
            createProvisioningProfiles(context, publisher, other.artifact.id, { bundleIds: [APP] }),
        ).rejects.toMatchObject({ code: "provisioning.team-mismatch" });
    });

    it("refuses bundle IDs that are neither the app's nor its build's extensions', and unregistered ones, before changing anything", async () => {
        const { context, publisher, boxie } = await generating();
        const attempt = (bundleIds: string[]) =>
            createProvisioningProfiles(context, publisher, boxie.artifact.id, { bundleIds });

        for (const foreign of ["com.example.boxiewidget", "com.example", `${APP}.pro`]) {
            await expect(attempt([APP, foreign])).rejects.toMatchObject({
                code: "provisioning.bundle-id-invalid",
            });
        }
        context.apple.bundleIds.delete(WIDGET);
        await expect(attempt([APP, WIDGET])).rejects.toMatchObject({
            code: "provisioning.bundle-id-unregistered",
        });
        expect(context.apple.calls).not.toContain("listProfiles");
        expect(context.apple.calls).not.toContain("createProfile");
    });

    it("accepts any identifier under the app's for a build published before its extensions were read", async () => {
        const { context, publisher, boxie } = await generating();
        await context.persistence.db
            .update(artifacts)
            .set({ extensions: null })
            .where(eq(artifacts.id, boxie.artifact.id));
        context.apple.bundleIds.set(`${APP}.pro`, "BND_PRO");

        const generated = await createProvisioningProfiles(context, publisher, boxie.artifact.id, {
            bundleIds: [APP, `${APP}.pro`],
        });

        expect(generated.profiles.map(profile => profile.bundleId)).toEqual([APP, `${APP}.pro`]);
    });

    it("answers a transient Apple failure as unavailable and a refusal with Apple's explanation", async () => {
        const { context, publisher, boxie } = await generating();
        const request = { bundleIds: [APP] };
        context.apple.fail("listCertificates", new AppleDeveloperError("transient", "Timed out."));
        context.apple.fail(
            "createProfile",
            new AppleDeveloperError("permanent", "There are no current certificates.", 409),
        );

        await expect(
            createProvisioningProfiles(context, publisher, boxie.artifact.id, request),
        ).rejects.toMatchObject({ code: "provisioning.apple-unavailable" });
        await expect(
            createProvisioningProfiles(context, publisher, boxie.artifact.id, request),
        ).rejects.toMatchObject({
            code: "provisioning.apple-refused",
            message: "There are no current certificates.",
        });
    });
});
