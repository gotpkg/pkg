import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { testContext } from "../../test/context";
import { seedMember } from "../../test/members";
import {
    asPublisher,
    boxie,
    bodyOf,
    publishFixture,
    sha256Hex,
    stageIpa,
} from "../../test/publishing";
import { apps, artifacts } from "../db/catalog";
import { notificationOutbox, pushSubscriptions } from "../db/delivery";
import { buildFixtureIpa, fixtureIpaEntries, fixtureProfile } from "../testing/fixtures/ipa";
import { buildZip } from "../testing/fixtures/zip";
import { putUploadPart } from "../uploads/parts";
import { getUpload, createUpload } from "../uploads/uploads";
import { publishUpload } from "./publish";

async function server() {
    const context = await testContext({ uploadPartBytes: 1024 });
    const admin = await seedMember(context, "admin@example.com", "administrator");
    return { context, admin, publisher: asPublisher(admin) };
}

const icloud = (environment: string) => ({
    "com.apple.developer.icloud-container-identifiers": ["iCloud.boxie"],
    "com.apple.developer.icloud-container-environment": environment,
});

describe("publishUpload", () => {
    it("publishes a new app's first build as current", async () => {
        const { context, publisher } = await server();
        const receipt = await publishFixture(
            context,
            publisher,
            {},
            { notes: "First", description: "Boxes" },
        );
        expect(receipt).toMatchObject({
            app: { teamId: "ABCDE12345", bundleId: "com.example.boxie", name: "Boxie" },
            release: {
                version: "1.0",
                build: "100",
                notes: "First",
                publishedAt: context.clock.now(),
            },
            outcome: "published",
            current: { selected: true, artifactId: receipt.artifact.id },
            notifications: { state: "none", recipients: 0 },
        });
        const [app] = await context.persistence.db.select().from(apps);
        expect(app).toMatchObject({ description: "Boxes", currentArtifactId: receipt.artifact.id });
    });

    it("publishes a build whose profile lists no readable certificate, recording none", async () => {
        const { context, publisher } = await server();
        const entries = fixtureIpaEntries(boxie).map(entry =>
            entry.name.endsWith("Boxie.app/embedded.mobileprovision")
                ? {
                      ...entry,
                      data: fixtureProfile(boxie, { DeveloperCertificates: [new Uint8Array(16)] }),
                  }
                : entry,
        );
        const uploadId = await stageIpa(context, publisher, buildZip(entries));
        const receipt = await publishUpload(context, publisher, uploadId, {
            notes: "",
            expectedCurrentArtifactId: null,
            allowCompatibilityChanges: false,
        });
        expect(receipt.outcome).toBe("published");
        const [artifact] = await context.persistence.db.select().from(artifacts);
        expect(artifact?.signingCertificates).toBeNull();
    });

    it("keeps the extensions and signing certificates the IPA's profiles name with the artifact", async () => {
        const { context, publisher } = await server();
        const receipt = await publishFixture(context, publisher, {
            devices: ["00008110-0001"],
            extensions: [{ bundleId: "com.example.boxie.NotificationService" }],
            certificateSerials: ["0A1B"],
        });
        const [artifact] = await context.persistence.db
            .select()
            .from(artifacts)
            .where(eq(artifacts.id, receipt.artifact.id));
        expect(artifact).toMatchObject({
            extensions: [
                {
                    bundleId: "com.example.boxie.NotificationService",
                    provisionedDevices: ["00008110-0001"],
                    profileExpiresAt: boxie.profileExpiresAt?.toISOString(),
                },
            ],
            signingCertificates: ["0A1B"],
            reprovisionedAt: null,
        });
    });

    it("queues one notification per subscription of an active member, in the same step", async () => {
        const { context, admin, publisher } = await server();
        const now = context.clock.now();
        await context.persistence.db.insert(pushSubscriptions).values({
            id: "sub_1",
            memberId: admin.memberId,
            clientInstallationId: "c1",
            token: "aa",
            environment: "production",
            topic: "dev.gotpkg.pkg",
            createdAt: now,
            updatedAt: now,
        });
        const receipt = await publishFixture(context, publisher);
        expect(receipt.notifications).toEqual({ state: "queued", recipients: 1 });
        const repeated = await publishFixture(context, publisher);
        expect(repeated).toMatchObject({
            outcome: "existing",
            notifications: { state: "none", recipients: 0 },
        });
        expect(await context.persistence.db.select().from(notificationOutbox)).toHaveLength(1);
    });

    it("is idempotent: repeating returns the artifact with outcome existing and changes nothing", async () => {
        const { context, publisher } = await server();
        const uploadId = await stageIpa(context, publisher, buildFixtureIpa(boxie));
        const input = {
            notes: "",
            expectedCurrentArtifactId: null,
            allowCompatibilityChanges: false,
        };
        const first = await publishUpload(context, publisher, uploadId, input);
        const again = await publishUpload(context, publisher, uploadId, input);
        expect(again).toMatchObject({
            outcome: "existing",
            artifact: first.artifact,
            current: { selected: false },
        });
        expect((await getUpload(context, publisher, uploadId)).state).toBe("published");
    });

    it("refuses other bytes for an equivalent version/build, even after withdrawal", async () => {
        const { context, publisher } = await server();
        const first = await publishFixture(context, publisher);
        await context.persistence.db.update(artifacts).set({ withdrawnAt: context.clock.now() });
        await expect(
            publishFixture(
                context,
                publisher,
                { version: "1.0.0", build: "100.0", deviceFamilies: [1, 2] },
                {
                    expectedCurrentArtifactId: first.artifact.id,
                },
            ),
        ).rejects.toMatchObject({ code: "publication.version-build-reused" });
    });

    it("refuses identical bytes with different notes", async () => {
        const { context, publisher } = await server();
        await publishFixture(context, publisher, {}, { notes: "one" });
        await expect(
            publishFixture(context, publisher, {}, { notes: "two" }),
        ).rejects.toMatchObject({
            code: "publication.metadata-conflict",
        });
    });

    it("refuses a version/build that is not newer, compared numerically", async () => {
        const { context, publisher } = await server();
        const first = await publishFixture(context, publisher, { version: "1.10", build: "1" });
        await expect(
            publishFixture(
                context,
                publisher,
                { version: "1.9", build: "999" },
                { expectedCurrentArtifactId: first.artifact.id },
            ),
        ).rejects.toMatchObject({ code: "publication.not-newer" });
    });

    it("refuses compatibility changes unless allowed and explained, then records them", async () => {
        const { context, publisher } = await server();
        const first = await publishFixture(context, publisher, {
            entitlements: icloud("Development"),
        });
        const next = { build: "101", entitlements: icloud("Production") };
        const expected = { expectedCurrentArtifactId: first.artifact.id };
        await expect(publishFixture(context, publisher, next, expected)).rejects.toMatchObject({
            code: "publication.compatibility-change",
            facts: {
                compatibilityChanges: [
                    {
                        kind: "icloud-environment",
                        previous: ["Development"],
                        current: ["Production"],
                    },
                ],
            },
        });
        await expect(
            publishFixture(context, publisher, next, {
                ...expected,
                allowCompatibilityChanges: true,
            }),
        ).rejects.toMatchObject({ code: "publication.compatibility-notes-required" });
        const receipt = await publishFixture(context, publisher, next, {
            ...expected,
            allowCompatibilityChanges: true,
            notes: "Moves to the Production iCloud environment.",
        });
        const [artifact] = await context.persistence.db
            .select()
            .from(artifacts)
            .where(eq(artifacts.id, receipt.artifact.id));
        expect(artifact?.compatibilityChanges).toEqual([
            { kind: "icloud-environment", previous: ["Development"], current: ["Production"] },
        ]);
    });

    it("selects the current build compare-and-set and leaves a refused upload staged", async () => {
        const { context, publisher } = await server();
        const first = await publishFixture(context, publisher);
        const uploadId = await stageIpa(
            context,
            publisher,
            buildFixtureIpa({ ...boxie, build: "101" }),
        );
        const input = { notes: "", allowCompatibilityChanges: false };
        await expect(
            publishUpload(context, publisher, uploadId, {
                ...input,
                expectedCurrentArtifactId: null,
            }),
        ).rejects.toMatchObject({
            code: "publication.current-changed",
            facts: { currentArtifactId: first.artifact.id },
        });
        expect((await getUpload(context, publisher, uploadId)).state).toBe("staged");
        const receipt = await publishUpload(context, publisher, uploadId, {
            ...input,
            expectedCurrentArtifactId: first.artifact.id,
        });
        expect(receipt.current).toEqual({ selected: true, artifactId: receipt.artifact.id });
    });

    it("lets exactly one of two concurrent publications against the same current build win", async () => {
        const { context, publisher } = await server();
        const first = await publishFixture(context, publisher);
        const uploads = [
            await stageIpa(context, publisher, buildFixtureIpa({ ...boxie, build: "101" })),
            await stageIpa(context, publisher, buildFixtureIpa({ ...boxie, build: "102" })),
        ];
        const input = {
            notes: "",
            allowCompatibilityChanges: false,
            expectedCurrentArtifactId: first.artifact.id,
        };
        const results = await Promise.allSettled(
            uploads.map(id => publishUpload(context, publisher, id, input)),
        );
        const won = results.flatMap(result =>
            result.status === "fulfilled" ? [result.value] : [],
        );
        expect(won).toHaveLength(1);
        const [app] = await context.persistence.db.select().from(apps);
        expect(app?.currentArtifactId).toBe(won[0]?.artifact.id);
        // Build 101 publishing after 102 is also older than the newest release; build 102 after
        // 101 can only have lost the compare-and-set.
        const refused = results.find(result => result.status === "rejected");
        const allowed =
            won[0]?.release.build === "101"
                ? ["publication.current-changed"]
                : ["publication.current-changed", "publication.not-newer"];
        expect(allowed).toContain(refused?.status === "rejected" && refused.reason.code);
    });

    it("blocks publication until every part arrived and the whole digest matches", async () => {
        const { context, publisher } = await server();
        const ipa = buildFixtureIpa(boxie);
        const { upload } = await createUpload(context, publisher, {
            size: ipa.length,
            sha256: sha256Hex(new Uint8Array(1)),
            idempotencyKey: "x",
        });
        const input = {
            notes: "",
            expectedCurrentArtifactId: null,
            allowCompatibilityChanges: false,
        };
        await expect(publishUpload(context, publisher, upload.id, input)).rejects.toMatchObject({
            code: "upload.parts-missing",
        });
        for (let part = 1; part <= upload.partCount; part++) {
            const slice = ipa.slice((part - 1) * 1024, part * 1024);
            await putUploadPart(context, publisher, upload.id, part, {
                body: bodyOf(slice),
                length: slice.length,
                sha256: sha256Hex(slice),
            });
        }
        await expect(publishUpload(context, publisher, upload.id, input)).rejects.toMatchObject({
            code: "upload.digest-mismatch",
        });
        const after = await getUpload(context, publisher, upload.id);
        expect(after).toMatchObject({ state: "staged", receivedParts: [] });
        expect(await context.persistence.db.select().from(artifacts)).toEqual([]);
    });

    it("refuses an invalid IPA and keeps the upload staged", async () => {
        const { context, publisher } = await server();
        const uploadId = await stageIpa(
            context,
            publisher,
            buildFixtureIpa({ ...boxie, profileExpiresAt: new Date("2026-12-09T00:00:00Z") }),
        );
        context.clock.advance(2 * 24 * 3600 * 1000);
        await expect(
            publishUpload(context, publisher, uploadId, {
                notes: "",
                expectedCurrentArtifactId: null,
                allowCompatibilityChanges: false,
            }),
        ).rejects.toMatchObject({ code: "upload.expired" });
        const fresh = await stageIpa(
            context,
            publisher,
            new TextEncoder().encode("not a zip at all"),
        );
        await expect(
            publishUpload(context, publisher, fresh, {
                notes: "",
                expectedCurrentArtifactId: null,
                allowCompatibilityChanges: false,
            }),
        ).rejects.toMatchObject({ code: "ipa.invalid-archive" });
        expect((await getUpload(context, publisher, fresh)).state).toBe("staged");
    });

    it("keeps automation credentials to their apps", async () => {
        const { context, admin } = await server();
        const scoped = {
            kind: "automation" as const,
            credential: { id: "auc_1", appIds: ["app_other"], createdBy: admin.memberId },
        };
        await expect(publishFixture(context, scoped)).rejects.toMatchObject({
            code: "publication.app-not-in-scope",
        });
        const unscoped = {
            kind: "automation" as const,
            credential: { id: "auc_2", appIds: null, createdBy: admin.memberId },
        };
        expect((await publishFixture(context, unscoped)).outcome).toBe("published");
    });

    it("publishes nothing when storage fails while verifying", async () => {
        const { context, publisher } = await server();
        const uploadId = await stageIpa(context, publisher, buildFixtureIpa(boxie));
        context.storage.get = async () => {
            throw new Error("storage is down");
        };
        await expect(
            publishUpload(context, publisher, uploadId, {
                notes: "",
                expectedCurrentArtifactId: null,
                allowCompatibilityChanges: false,
            }),
        ).rejects.toThrow("storage is down");
        expect(await context.persistence.db.select().from(artifacts)).toEqual([]);
        expect(await context.persistence.db.select().from(apps)).toEqual([]);
    });
});
