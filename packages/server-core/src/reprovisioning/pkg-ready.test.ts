import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

import { type TestContext, testContext } from "../../test/context";
import { seedMember } from "../../test/members";
import { asPublisher, publishFixture } from "../../test/publishing";
import { reprovisionFixture } from "../../test/reprovisioning";
import { allowList } from "../db/membership";
import { devices } from "../db/provisioning";
import type { FixtureIpaOptions } from "../testing/fixtures/ipa";

const udidA = "00008110-000A1B2C3D4E5F6A";
const udidB = "00008110-000B1B2C3D4E5F6B";
const udidC = "00008110-000C1B2C3D4E5F6C";
const pkg: Partial<FixtureIpaOptions> = {
    teamId: "PKGTEAM123",
    bundleId: "dev.gotpkg.pkg",
    name: "pkg",
    extensions: [{ bundleId: "dev.gotpkg.pkg.NotificationService" }],
};

let devicesSeeded = 0;

async function enroll(
    context: TestContext,
    memberId: string,
    udid: string,
    removed = false,
): Promise<string> {
    const id = `dev_${++devicesSeeded}`;
    const now = context.clock.now();
    await context.persistence.db.insert(devices).values({
        id,
        memberId,
        udid,
        label: `iPhone ${devicesSeeded}`,
        enrolledAt: now,
        updatedAt: now,
        removedAt: removed ? now : null,
    });
    return id;
}

async function server() {
    const context = await testContext({ uploadPartBytes: 4096 });
    const admin = await seedMember(context, "admin@example.com", "administrator");
    const member = await seedMember(context, "member@example.com");
    return { context, publisher: asPublisher(admin), member };
}

describe("pkg ready emails", () => {
    it("tells a member once for each enrolled device pkg's current build covers, across publication and re-provisioning", async () => {
        const { context, publisher, member } = await server();
        const first = await enroll(context, member.memberId, udidA);
        await enroll(context, member.memberId, udidB.toLowerCase());
        const published = await publishFixture(context, publisher, { ...pkg, devices: [udidA] });
        expect(published.notifications).toEqual({ state: "none", recipients: 0 });
        expect(context.email.sent.map(email => [email.to, email.subject])).toEqual([
            ["member@example.com", "pkg is ready to install on iPhone 1"],
        ]);
        expect(context.email.sent[0]?.text).toContain("https://server.example.com");
        const [device] = await context.persistence.db
            .select()
            .from(devices)
            .where(eq(devices.id, first));
        expect(device?.pkgReadyEmailedAt).toEqual(context.clock.now());

        const { receipt } = await reprovisionFixture(context, publisher, published.artifact.id, {
            ...pkg,
            devices: [udidA, udidB],
        });
        expect(receipt.membersEmailed).toBe(1);
        expect(context.email.sent.map(email => email.subject)).toEqual([
            "pkg is ready to install on iPhone 1",
            "pkg is ready to install on iPhone 2",
        ]);
        const again = await reprovisionFixture(context, publisher, published.artifact.id, {
            ...pkg,
            devices: [udidB, udidA, udidC],
        });
        expect(again.receipt.membersEmailed).toBe(0);
        expect(context.email.sent).toHaveLength(2);
    });

    it("leaves out removed devices, inactive members, devices an extension misses and other apps", async () => {
        const { context, publisher, member } = await server();
        const disabled = await seedMember(context, "disabled@example.com");
        await context.persistence.db
            .update(allowList)
            .set({ state: "disabled" })
            .where(eq(allowList.memberId, disabled.memberId));
        await enroll(context, member.memberId, udidA, true);
        await enroll(context, disabled.memberId, udidB);
        await enroll(context, member.memberId, udidC);
        await publishFixture(context, publisher, { devices: [udidA, udidB, udidC] });
        await publishFixture(context, publisher, {
            ...pkg,
            devices: [udidA, udidB, udidC],
            extensions: [
                { bundleId: "dev.gotpkg.pkg.NotificationService", devices: [udidA, udidB] },
            ],
        });
        expect(context.email.sent).toEqual([]);
    });

    it("tells the member with a later build when the email could not be sent", async () => {
        const { context, publisher, member } = await server();
        await enroll(context, member.memberId, udidA);
        const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
        context.email.failing = true;
        const published = await publishFixture(context, publisher, { ...pkg, devices: [udidA] });
        expect(published.outcome).toBe("published");
        expect(logged).toHaveBeenCalledWith(expect.not.stringContaining("https://"));
        logged.mockRestore();
        context.email.failing = false;
        const { receipt } = await reprovisionFixture(context, publisher, published.artifact.id, {
            ...pkg,
            devices: [udidA, udidB],
        });
        expect(receipt.membersEmailed).toBe(1);
        expect(context.email.sent).toHaveLength(1);
    });
});
