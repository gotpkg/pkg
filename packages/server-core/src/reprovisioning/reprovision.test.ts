import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { testContext } from "../../test/context";
import { seedMember } from "../../test/members";
import { asPublisher, boxie, publishFixture, stageIpa } from "../../test/publishing";
import { reprovisionFixture } from "../../test/reprovisioning";
import { withdrawArtifact } from "../catalog/administration";
import { apps, artifacts } from "../db/catalog";
import { notificationOutbox, pushSubscriptions } from "../db/delivery";
import { auditReceipts } from "../db/membership";
import { publishUpload } from "../publication/publish";
import { buildFixtureIpa, type FixtureIpaOptions } from "../testing/fixtures/ipa";
import { getUpload } from "../uploads/uploads";
import { reprovisionArtifact } from "./reprovision";

const udidA = "00008110-000A1B2C3D4E5F6A";
const udidB = "00008110-000B1B2C3D4E5F6B";
const service = { bundleId: "com.example.boxie.NotificationService" };
const appGroups = "com.apple.security.application-groups";
const published: Partial<FixtureIpaOptions> = { devices: [udidA], extensions: [service] };
const resigned: Partial<FixtureIpaOptions> = {
    devices: [udidA, udidB],
    extensions: [service],
    profileExpiresAt: new Date("2028-01-01T00:00:00Z"),
    certificateSerials: ["0B0B"],
};

async function server() {
    const context = await testContext({ uploadPartBytes: 4096 });
    const admin = await seedMember(context, "admin@example.com", "administrator");
    const publisher = asPublisher(admin);
    const receipt = await publishFixture(context, publisher, published);
    const artifactId = receipt.artifact.id;
    const artifact = async () => {
        const [row] = await context.persistence.db
            .select()
            .from(artifacts)
            .where(eq(artifacts.id, artifactId));
        return row;
    };
    return { context, admin, publisher, receipt, artifactId, artifact };
}

async function refusal(promise: Promise<unknown>) {
    return promise.then(
        () => "reprovisioned",
        (error: { code?: string }) => error.code,
    );
}

describe("reprovisionArtifact", () => {
    it("replaces the current build's IPA in place, keeping its ID, version and build", async () => {
        const { context, publisher, receipt, artifactId, artifact } = await server();
        const {
            uploadId,
            bytes,
            sha256,
            receipt: done,
        } = await reprovisionFixture(context, publisher, artifactId, resigned);
        expect(done).toEqual({
            app: {
                id: receipt.app.id,
                teamId: "ABCDE12345",
                bundleId: "com.example.boxie",
                name: "Boxie",
            },
            artifact: {
                id: artifactId,
                version: "1.0",
                build: "100",
                sha256,
                size: bytes.length,
                previousSha256: receipt.artifact.sha256,
                profileExpiresAt: new Date("2028-01-01T00:00:00Z"),
                reprovisionedAt: context.clock.now(),
            },
            outcome: "reprovisioned",
            devices: { added: [udidB], removed: [] },
            membersEmailed: 0,
        });
        expect(await artifact()).toMatchObject({
            id: artifactId,
            version: "1.0",
            build: "100",
            sha256,
            size: bytes.length,
            storageKey: `artifacts/${uploadId}.ipa`,
            provisionedDevices: [udidA, udidB],
            extensions: [
                {
                    bundleId: service.bundleId,
                    provisionedDevices: [udidA, udidB],
                    profileExpiresAt: "2028-01-01T00:00:00.000Z",
                },
            ],
            signingCertificates: ["0B0B"],
            profileExpiresAt: new Date("2028-01-01T00:00:00Z"),
            reprovisionedAt: context.clock.now(),
            publishedAt: receipt.release.publishedAt,
        });
        const [app] = await context.persistence.db.select().from(apps);
        expect(app?.currentArtifactId).toBe(artifactId);
        expect(await getUpload(context, publisher, uploadId)).toMatchObject({
            state: "published",
            artifactId,
        });
    });

    it("queues no new-build notification and records an audit receipt", async () => {
        const context = await testContext({ uploadPartBytes: 4096 });
        const admin = await seedMember(context, "admin@example.com", "administrator");
        const now = context.clock.now();
        await context.persistence.db.insert(pushSubscriptions).values({
            id: "sub_1",
            memberId: admin.memberId,
            clientInstallationId: "install-1",
            token: "a".repeat(64),
            environment: "production",
            topic: "dev.gotpkg.pkg",
            createdAt: now,
            updatedAt: now,
        });
        const publisher = asPublisher(admin);
        const receipt = await publishFixture(context, publisher, published);
        expect(await context.persistence.db.select().from(notificationOutbox)).toHaveLength(1);
        const { uploadId, sha256 } = await reprovisionFixture(
            context,
            publisher,
            receipt.artifact.id,
            resigned,
        );
        expect(await context.persistence.db.select().from(notificationOutbox)).toHaveLength(1);
        const audits = await context.persistence.db
            .select()
            .from(auditReceipts)
            .where(eq(auditReceipts.action, "artifact.reprovisioned"));
        expect(audits).toEqual([
            expect.objectContaining({
                actor: `member:${admin.memberId}`,
                subject: receipt.artifact.id,
                details: expect.objectContaining({
                    uploadId,
                    previousSha256: receipt.artifact.sha256,
                    sha256,
                }),
            }),
        ]);
    });

    it("returns an equivalent receipt with outcome existing when repeated, and changes nothing", async () => {
        const { context, publisher, artifactId, artifact } = await server();
        const first = await reprovisionFixture(context, publisher, artifactId, resigned);
        const before = await artifact();
        context.clock.advance(60_000);
        const again = await reprovisionArtifact(context, publisher, first.uploadId, { artifactId });
        expect(again).toEqual({ ...first.receipt, outcome: "existing" });
        expect(await artifact()).toEqual(before);
        const audits = await context.persistence.db.select().from(auditReceipts);
        expect(audits.filter(audit => audit.action === "artifact.reprovisioned")).toHaveLength(1);
    });

    it("treats an IPA identical to the current one as already in place", async () => {
        const { context, publisher, receipt, artifactId, artifact } = await server();
        const before = await artifact();
        const { uploadId, receipt: same } = await reprovisionFixture(
            context,
            publisher,
            artifactId,
            published,
        );
        expect(same).toMatchObject({
            outcome: "existing",
            artifact: {
                sha256: receipt.artifact.sha256,
                previousSha256: receipt.artifact.sha256,
                reprovisionedAt: receipt.release.publishedAt,
            },
            devices: { added: [], removed: [] },
        });
        expect(await artifact()).toEqual(before);
        expect((await getUpload(context, publisher, uploadId)).state).toBe("published");
        expect(context.storage.objects.has(`artifacts/${uploadId}.ipa`)).toBe(false);
    });

    it("refuses an IPA that is not the same build signed again, and keeps the upload staged", async () => {
        const { context, publisher, artifactId, artifact } = await server();
        const before = await artifact();
        const differences: Partial<FixtureIpaOptions>[] = [
            { teamId: "ZZZZZ99999" },
            { bundleId: "com.example.other" },
            { version: "1.1" },
            { build: "101" },
            { signingMode: "ad-hoc" },
            { extensions: [] },
            { extensions: [service, { bundleId: "com.example.boxie.Widgets" }] },
        ];
        for (const difference of differences) {
            const uploadId = await stageIpa(
                context,
                publisher,
                buildFixtureIpa({ ...boxie, ...resigned, ...difference }),
            );
            expect(
                await refusal(reprovisionArtifact(context, publisher, uploadId, { artifactId })),
            ).toBe("reprovision.mismatch");
            expect((await getUpload(context, publisher, uploadId)).state).toBe("staged");
        }
        expect(await artifact()).toEqual(before);
    });

    it("names what differs in a mismatch", async () => {
        const { context, publisher, artifactId } = await server();
        await expect(
            reprovisionFixture(context, publisher, artifactId, {
                ...resigned,
                version: "2.0",
                build: "7",
            }),
        ).rejects.toMatchObject({
            code: "reprovision.mismatch",
            facts: { differences: ["version", "build"] },
        });
    });

    it("refuses a change of the compatibility entitlements", async () => {
        const { context, publisher, artifactId } = await server();
        await expect(
            reprovisionFixture(context, publisher, artifactId, {
                ...resigned,
                entitlements: { "aps-environment": "development" },
            }),
        ).rejects.toMatchObject({
            code: "reprovision.compatibility-change",
            facts: {
                compatibilityChanges: [
                    { kind: "aps-environment", previous: [], current: ["development"] },
                ],
            },
        });
    });

    it("refuses a re-signed extension whose compatibility entitlements changed, naming it", async () => {
        const context = await testContext({ uploadPartBytes: 4096 });
        const publisher = asPublisher(
            await seedMember(context, "admin@example.com", "administrator"),
        );
        const grouped = { ...service, entitlements: { [appGroups]: ["group.boxie"] } };
        const receipt = await publishFixture(context, publisher, {
            ...published,
            extensions: [grouped],
        });
        await expect(
            reprovisionFixture(context, publisher, receipt.artifact.id, resigned),
        ).rejects.toMatchObject({
            code: "reprovision.compatibility-change",
            message: expect.stringContaining(service.bundleId),
            facts: {
                extensions: [
                    {
                        bundleId: service.bundleId,
                        compatibilityChanges: [
                            { kind: "app-groups", previous: ["group.boxie"], current: [] },
                        ],
                    },
                ],
            },
        });
        const { receipt: kept } = await reprovisionFixture(
            context,
            publisher,
            receipt.artifact.id,
            { ...resigned, extensions: [grouped] },
        );
        expect(kept.outcome).toBe("reprovisioned");
    });

    it("skips the extensions' compatibility for a build stored before it was read", async () => {
        const { context, publisher, artifactId, artifact } = await server();
        const stored = await artifact();
        await context.persistence.db
            .update(artifacts)
            .set({
                extensions: (stored?.extensions ?? []).map(extension => ({
                    bundleId: extension.bundleId,
                    provisionedDevices: extension.provisionedDevices,
                    profileExpiresAt: extension.profileExpiresAt,
                })),
            })
            .where(eq(artifacts.id, artifactId));
        const { receipt } = await reprovisionFixture(context, publisher, artifactId, {
            ...resigned,
            extensions: [{ ...service, entitlements: { [appGroups]: ["group.boxie"] } }],
        });
        expect(receipt.outcome).toBe("reprovisioned");
    });

    it("refuses an IPA whose extension's profile has expired, even one inspected before", async () => {
        const { context, publisher, artifactId } = await server();
        const expired = { ...service, profileExpiresAt: new Date("2026-12-01T00:00:00Z") };
        await expect(
            reprovisionFixture(context, publisher, artifactId, {
                ...resigned,
                extensions: [expired],
            }),
        ).rejects.toMatchObject({ code: "ipa.profile-expired" });
        const soon = new Date(context.clock.now().getTime() + 60 * 60 * 1000);
        const uploadId = await stageIpa(
            context,
            publisher,
            buildFixtureIpa({
                ...boxie,
                ...resigned,
                extensions: [{ ...service, profileExpiresAt: soon }],
            }),
        );
        // A refused publication of the same build inspects the upload and keeps the inspection.
        await expect(
            publishUpload(context, publisher, uploadId, {
                notes: "",
                expectedCurrentArtifactId: artifactId,
                allowCompatibilityChanges: false,
            }),
        ).rejects.toMatchObject({ code: "publication.version-build-reused" });
        context.clock.advance(2 * 60 * 60 * 1000);
        expect(
            await refusal(reprovisionArtifact(context, publisher, uploadId, { artifactId })),
        ).toBe("ipa.profile-expired");
    });

    it("refuses an app and extensions provisioned for different devices, compared without case", async () => {
        const { context, publisher, artifactId } = await server();
        await expect(
            reprovisionFixture(context, publisher, artifactId, {
                ...resigned,
                extensions: [{ ...service, devices: [udidA] }],
            }),
        ).rejects.toMatchObject({
            code: "reprovision.devices-inconsistent",
            facts: { extensions: [service.bundleId] },
        });
        const { receipt } = await reprovisionFixture(context, publisher, artifactId, {
            ...resigned,
            extensions: [{ ...service, devices: [udidB.toLowerCase(), udidA.toLowerCase()] }],
        });
        expect(receipt.outcome).toBe("reprovisioned");
    });

    it("refuses a build that is not current, was withdrawn or does not exist", async () => {
        const { context, publisher, artifactId } = await server();
        const missing = await stageIpa(
            context,
            publisher,
            buildFixtureIpa({ ...boxie, ...resigned }),
        );
        expect(
            await refusal(
                reprovisionArtifact(context, publisher, missing, { artifactId: "art_x" }),
            ),
        ).toBe("artifact.not-found");
        await publishFixture(
            context,
            publisher,
            { ...published, build: "101" },
            { expectedCurrentArtifactId: artifactId },
        );
        expect(
            await refusal(reprovisionArtifact(context, publisher, missing, { artifactId })),
        ).toBe("artifact.not-current");
        const other = await server();
        await withdrawArtifact(other.context, other.admin, other.artifactId);
        await expect(
            reprovisionFixture(other.context, other.publisher, other.artifactId, resigned),
        ).rejects.toMatchObject({ code: "artifact.not-current" });
    });

    it("keeps administrators' and automation credentials' rights", async () => {
        const { context, admin, artifactId } = await server();
        const member = await seedMember(context, "member@example.com");
        const uploadId = await stageIpa(
            context,
            asPublisher(admin),
            buildFixtureIpa({ ...boxie, ...resigned }),
        );
        expect(
            await refusal(
                reprovisionArtifact(context, asPublisher(member), uploadId, { artifactId }),
            ),
        ).toBe("auth.forbidden");
        const automation = (appIds: string[] | null) => ({
            kind: "automation" as const,
            credential: { id: "auc_1", appIds, createdBy: admin.memberId },
        });
        expect(
            await refusal(
                reprovisionArtifact(context, automation(["app_other"]), uploadId, { artifactId }),
            ),
        ).toBe("publication.app-not-in-scope");
        expect(
            await refusal(reprovisionArtifact(context, automation(null), uploadId, { artifactId })),
        ).toBe("reprovisioned");
    });

    it("decides again when another re-provisioning replaced the IPA first", async () => {
        const { context, publisher, artifactId, artifact } = await server();
        const late = await stageIpa(context, publisher, buildFixtureIpa({ ...boxie, ...resigned }));
        const atomic = context.persistence.atomic.bind(context.persistence);
        let winnerSha256: string | undefined;
        context.persistence.atomic = async units => {
            context.persistence.atomic = atomic;
            const winner = await reprovisionFixture(context, publisher, artifactId, {
                ...resigned,
                devices: [udidB, udidA],
            });
            winnerSha256 = winner.sha256;
            return atomic(units);
        };
        const receipt = await reprovisionArtifact(context, publisher, late, { artifactId });
        expect(receipt).toMatchObject({
            outcome: "reprovisioned",
            artifact: { previousSha256: winnerSha256 },
            devices: { added: [], removed: [] },
        });
        expect((await artifact())?.storageKey).toBe(`artifacts/${late}.ipa`);
    });

    it("refuses when a newer build became current between reading and writing", async () => {
        const { context, publisher, artifactId, artifact } = await server();
        const before = await artifact();
        const uploadId = await stageIpa(
            context,
            publisher,
            buildFixtureIpa({ ...boxie, ...resigned }),
        );
        const atomic = context.persistence.atomic.bind(context.persistence);
        context.persistence.atomic = async units => {
            context.persistence.atomic = atomic;
            await publishFixture(
                context,
                publisher,
                { ...published, build: "101" },
                { expectedCurrentArtifactId: artifactId },
            );
            return atomic(units);
        };
        expect(
            await refusal(reprovisionArtifact(context, publisher, uploadId, { artifactId })),
        ).toBe("artifact.not-current");
        expect(await artifact()).toEqual(before);
        expect((await getUpload(context, publisher, uploadId)).state).toBe("staged");
    });
});
