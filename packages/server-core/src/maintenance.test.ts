import { describe, expect, it } from "vitest";

import { testContext } from "../test/context";
import { seedMember } from "../test/members";
import { asPublisher, boxie, publishFixture, stageIpa } from "../test/publishing";
import { createInstallationGrant } from "./downloads/grants";
import { runMaintenance } from "./maintenance";
import { buildFixtureIpa } from "./testing/fixtures/ipa";
import { assembleUpload } from "./uploads/assemble";
import { findUpload } from "./uploads/records";
import { getUpload } from "./uploads/uploads";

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
});
