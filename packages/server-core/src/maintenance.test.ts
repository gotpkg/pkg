import { describe, expect, it } from "vitest";

import { testContext } from "../test/context";
import { seedMember } from "../test/members";
import { asPublisher, boxie, bodyOf, publishFixture, stageIpa } from "../test/publishing";
import { reprovisionFixture } from "../test/reprovisioning";
import { readAppArtwork } from "./catalog/apps";
import { createInstallationGrant } from "./downloads/grants";
import { runMaintenance } from "./maintenance";
import { publishUpload } from "./publication/publish";
import { fixturePng } from "./testing/fixtures/images";
import { buildFixtureIpa } from "./testing/fixtures/ipa";
import { putUploadArtwork } from "./uploads/artwork";
import { assembleUpload } from "./uploads/assemble";
import { findUpload } from "./uploads/records";
import { getUpload } from "./uploads/uploads";

const resigned = { devices: ["00008110-000B1B2C3D4E5F6B"] };

describe("runMaintenance", () => {
    it("expires abandoned uploads and their bytes but never a published artifact's", async () => {
        const context = await testContext({ uploadPartBytes: 1024 });
        const admin = await seedMember(context, "admin@example.com", "administrator");
        const publisher = asPublisher(admin);
        const published = await publishFixture(context, publisher);
        const abandoned = await stageIpa(
            context,
            publisher,
            buildFixtureIpa({ ...boxie, build: "200" }),
        );
        await createInstallationGrant(context, admin, published.artifact.id);
        const keysBefore = [...context.storage.objects.keys()];
        context.clock.advance(24 * 60 * 60 * 1000);
        expect(await runMaintenance(context)).toEqual({
            expiredUploads: 1,
            discardedUploads: 1,
            discardFailures: 0,
            expiredGrants: 1,
            prunedLaunchReports: 0,
            expiredUpdateCredentials: 0,
        });
        expect((await getUpload(context, publisher, abandoned)).state).toBe("expired");
        expect(context.storage.openMultipartCount).toBe(0);
        expect([...context.storage.objects.keys()]).toEqual(keysBefore);
        expect(await runMaintenance(context)).toMatchObject({
            expiredUploads: 0,
            expiredGrants: 0,
        });
    });

    it("retries deleting bytes that storage failed to delete, and goes on with the others", async () => {
        const context = await testContext({ uploadPartBytes: 1024 });
        const publisher = asPublisher(
            await seedMember(context, "admin@example.com", "administrator"),
        );
        const first = await stageIpa(context, publisher, buildFixtureIpa({ ...boxie, build: "1" }));
        const second = await stageIpa(
            context,
            publisher,
            buildFixtureIpa({ ...boxie, build: "2" }),
        );
        await assembleUpload(context, await findUpload(context, first));
        await assembleUpload(context, await findUpload(context, second));
        const remove = context.storage.delete.bind(context.storage);
        let failures = 0;
        context.storage.delete = async key => {
            if (key === `artifacts/${first}.ipa` && failures++ === 0)
                throw new Error("storage is down");
            return remove(key);
        };
        context.clock.advance(24 * 60 * 60 * 1000);
        expect(await runMaintenance(context)).toMatchObject({
            expiredUploads: 2,
            discardedUploads: 1,
            discardFailures: 1,
        });
        expect([...context.storage.objects.keys()]).toEqual([`artifacts/${first}.ipa`]);
        expect(await runMaintenance(context)).toMatchObject({
            expiredUploads: 0,
            discardedUploads: 1,
            discardFailures: 0,
        });
        expect(context.storage.objects.size).toBe(0);
        expect(await runMaintenance(context)).toMatchObject({ discardedUploads: 0 });
    });

    it("deletes a duplicate upload's bytes later when publication could not", async () => {
        const context = await testContext({ uploadPartBytes: 4096 });
        const publisher = asPublisher(
            await seedMember(context, "admin@example.com", "administrator"),
        );
        const first = await publishFixture(context, publisher);
        const artifactKeys = [...context.storage.objects.keys()];
        const remove = context.storage.delete.bind(context.storage);
        context.storage.delete = async () => {
            throw new Error("storage is down");
        };
        const duplicate = await publishFixture(context, publisher);
        expect(duplicate).toMatchObject({ outcome: "existing", artifact: first.artifact });
        expect(context.storage.objects.size).toBe(2);
        context.storage.delete = remove;
        expect(await runMaintenance(context)).toMatchObject({
            discardedUploads: 1,
            discardFailures: 0,
        });
        expect([...context.storage.objects.keys()]).toEqual(artifactKeys);
    });

    it("keeps an IPA re-provisioning replaced until the last grant issued for it expires", async () => {
        const context = await testContext({ uploadPartBytes: 4096 });
        const admin = await seedMember(context, "admin@example.com", "administrator");
        const publisher = asPublisher(admin);
        const published = await publishFixture(context, publisher);
        const [replaced] = [...context.storage.objects.keys()];
        await createInstallationGrant(context, admin, published.artifact.id);
        context.clock.advance(10 * 60 * 1000);
        const { uploadId } = await reprovisionFixture(
            context,
            publisher,
            published.artifact.id,
            resigned,
        );
        expect(await runMaintenance(context)).toMatchObject({ discardedUploads: 0 });
        expect(context.storage.objects.has(replaced ?? "")).toBe(true);
        context.clock.advance(5 * 60 * 1000);
        expect(await runMaintenance(context)).toMatchObject({
            discardedUploads: 1,
            expiredGrants: 1,
        });
        expect([...context.storage.objects.keys()]).toEqual([`artifacts/${uploadId}.ipa`]);
    });

    it("keeps the app's artwork when it deletes the IPA it was published with", async () => {
        const context = await testContext({ uploadPartBytes: 4096 });
        const admin = await seedMember(context, "admin@example.com", "administrator");
        const publisher = asPublisher(admin);
        const uploadId = await stageIpa(context, publisher, buildFixtureIpa(boxie));
        const png = fixturePng();
        await putUploadArtwork(context, publisher, uploadId, {
            length: png.length,
            body: bodyOf(png),
        });
        const published = await publishUpload(context, publisher, uploadId, {
            notes: "",
            expectedCurrentArtifactId: null,
            allowCompatibilityChanges: false,
        });
        await reprovisionFixture(context, publisher, published.artifact.id, resigned);
        expect(await runMaintenance(context)).toMatchObject({ discardedUploads: 1 });
        expect(context.storage.objects.has(`artifacts/${uploadId}.ipa`)).toBe(false);
        const artwork = await readAppArtwork(context, admin, published.app.id);
        expect(artwork.body).not.toBeNull();
    });
});
