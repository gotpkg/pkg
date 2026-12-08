import { describe, expect, it } from "vitest";

import { testContext } from "../test/context";
import { seedMember } from "../test/members";
import { asPublisher, boxie, publishFixture, stageIpa } from "../test/publishing";
import { createInstallationGrant } from "./downloads/grants";
import { runMaintenance } from "./maintenance";
import { buildFixtureIpa } from "./testing/fixtures/ipa";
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
});
