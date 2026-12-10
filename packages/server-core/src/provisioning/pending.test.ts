import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { testContext, type TestContext } from "../../test/context";
import { seedDevice } from "../../test/enrolled-devices";
import { seedMember } from "../../test/members";
import { asPublisher, publishFixture } from "../../test/publishing";
import { artifacts } from "../db/catalog";
import type { Publisher } from "../publishing/publisher";
import { getAppProvisioning, listPendingReprovisions } from "./pending";

const SAM_PHONE = "00008110-0000000000000001";
const KIM_PHONE = "00008110-0000000000000002";
const PENDING_PHONE = "00008110-0000000000000003";
const REMOVED_PHONE = "00008110-0000000000000004";
const PKG_TEAM = "PKGTEAM123";

async function provisioned() {
    const context = await testContext({ uploadPartBytes: 4096 });
    const admin = await seedMember(context, "admin@example.com", "administrator", "Ada");
    const sam = await seedMember(context, "sam@example.com", "member", "Sam");
    const kim = await seedMember(context, "kim@example.com", "member", "Kim");
    const samPhone = await seedDevice(context, sam, {
        udid: SAM_PHONE,
        label: "Sam's iPhone",
        state: "enabled",
    });
    await seedDevice(context, kim, { udid: KIM_PHONE, state: "enabled" });
    await seedDevice(context, kim, { udid: PENDING_PHONE, state: "pending" });
    await seedDevice(context, sam, { udid: REMOVED_PHONE, state: "enabled", removed: true });
    const publisher = asPublisher(admin);
    const boxie = await publishFixture(context, publisher, {
        teamId: PKG_TEAM,
        devices: [KIM_PHONE],
    });
    const covered = await publishFixture(context, publisher, {
        teamId: PKG_TEAM,
        bundleId: "com.example.covered",
        name: "Covered",
        devices: [SAM_PHONE.toLowerCase(), KIM_PHONE],
    });
    const other = await publishFixture(context, publisher, {
        name: "Elsewhere",
        devices: [PENDING_PHONE],
    });
    return { context, admin, sam, samPhone, publisher, boxie, covered, other };
}

const automation = (appIds: string[] | null): Publisher => ({
    kind: "automation",
    credential: { id: "aut_test", appIds, createdBy: "mem_admin" },
});

function withdraw(context: TestContext, artifactId: string) {
    return context.persistence.db
        .update(artifacts)
        .set({ withdrawnAt: context.clock.now() })
        .where(eq(artifacts.id, artifactId));
}

describe("listPendingReprovisions", () => {
    it("lists each pkg-team app whose current build misses an enabled device, with those devices", async () => {
        const { context, publisher, sam, samPhone, boxie } = await provisioned();

        const pending = await listPendingReprovisions(context, publisher);

        expect(pending).toEqual([
            {
                app: {
                    id: boxie.app.id,
                    teamId: PKG_TEAM,
                    bundleId: "com.example.boxie",
                    name: "Boxie",
                },
                artifact: expect.objectContaining({
                    id: boxie.artifact.id,
                    version: "1.0",
                    build: "100",
                    sha256: boxie.artifact.sha256,
                    signingMode: "development",
                }),
                missingDevices: [
                    {
                        id: samPhone,
                        udid: SAM_PHONE,
                        label: "Sam's iPhone",
                        member: { memberId: sam.memberId, name: "Sam", email: "sam@example.com" },
                    },
                ],
            },
        ]);
    });

    it("lists nothing on a server without an App Store Connect key", async () => {
        const { context, publisher } = await provisioned();

        expect(await listPendingReprovisions({ ...context, apple: null }, publisher)).toEqual([]);
    });

    it("shows an automation credential restricted to some apps only those apps", async () => {
        const { context, boxie, covered } = await provisioned();

        expect(await listPendingReprovisions(context, automation([covered.app.id]))).toEqual([]);
        const scoped = await listPendingReprovisions(context, automation([boxie.app.id]));
        expect(scoped.map(item => item.app.id)).toEqual([boxie.app.id]);
    });

    it("refuses a member who is not an administrator", async () => {
        const { context, sam } = await provisioned();

        await expect(listPendingReprovisions(context, asPublisher(sam))).rejects.toMatchObject({
            code: "auth.forbidden",
        });
    });
});

describe("getAppProvisioning", () => {
    it("reads an app whose current build covers every enabled device", async () => {
        const { context, publisher, covered } = await provisioned();

        const provisioning = await getAppProvisioning(context, publisher, covered.app.id);

        expect(provisioning.app.name).toBe("Covered");
        expect(provisioning.artifact.id).toBe(covered.artifact.id);
        expect(provisioning.missingDevices).toEqual([]);
    });

    it("misses a device an extension's profile leaves out, and names the extensions", async () => {
        const { context, publisher, covered } = await provisioned();
        await context.persistence.db
            .update(artifacts)
            .set({
                extensions: [
                    {
                        bundleId: "com.example.covered.widget",
                        provisionedDevices: [KIM_PHONE],
                        profileExpiresAt: "2027-12-01T00:00:00.000Z",
                    },
                ],
            })
            .where(eq(artifacts.id, covered.artifact.id));

        const provisioning = await getAppProvisioning(context, publisher, covered.app.id);

        expect(provisioning.artifact.extensions).toEqual(["com.example.covered.widget"]);
        expect(provisioning.missingDevices.map(device => device.udid)).toEqual([SAM_PHONE]);
    });

    it("answers an app of another team with no missing devices", async () => {
        const { context, publisher, other } = await provisioned();

        const provisioning = await getAppProvisioning(context, publisher, other.app.id);

        expect(provisioning.app.teamId).toBe("ABCDE12345");
        expect(provisioning.missingDevices).toEqual([]);
    });

    it("refuses an unknown app, an app without an available current build, and an app out of scope", async () => {
        const { context, publisher, boxie, covered } = await provisioned();
        await withdraw(context, boxie.artifact.id);

        await expect(getAppProvisioning(context, publisher, "app_unknown")).rejects.toMatchObject({
            code: "app.not-found",
        });
        await expect(getAppProvisioning(context, publisher, boxie.app.id)).rejects.toMatchObject({
            code: "artifact.not-found",
        });
        await expect(
            getAppProvisioning(context, automation([boxie.app.id]), covered.app.id),
        ).rejects.toMatchObject({ code: "publication.app-not-in-scope" });
    });
});
