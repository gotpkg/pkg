import { describe, expect, it } from "vitest";

import { testContext } from "../../test/context";
import { seedMember } from "../../test/members";
import { asPublisher, boxie, publishFixture } from "../../test/publishing";
import { reprovisionFixture } from "../../test/reprovisioning";
import { withdrawArtifact } from "../catalog/administration";
import { collectBytes } from "../streams/streams";
import { buildFixtureIpa } from "../testing/fixtures/ipa";
import { readArtifactIpa } from "./artifact-ipa";

async function server() {
    const context = await testContext({ uploadPartBytes: 4096 });
    const admin = await seedMember(context, "admin@example.com", "administrator");
    const publisher = asPublisher(admin);
    const receipt = await publishFixture(context, publisher);
    return { context, admin, publisher, artifactId: receipt.artifact.id };
}

async function refusal(promise: Promise<unknown>) {
    return promise.then(
        () => "served",
        (error: { code?: string }) => error.code,
    );
}

describe("readArtifactIpa", () => {
    it("streams the build's current IPA, the re-signed one once it was re-provisioned", async () => {
        const { context, publisher, artifactId } = await server();
        const published = buildFixtureIpa(boxie);
        const ipa = await readArtifactIpa(context, publisher, artifactId);
        expect(ipa.size).toBe(published.length);
        expect(await collectBytes(ipa.body, ipa.size)).toEqual(published);
        const resigned = await reprovisionFixture(context, publisher, artifactId, {
            devices: ["00008110-000B1B2C3D4E5F6B"],
        });
        const replaced = await readArtifactIpa(context, publisher, artifactId);
        expect(replaced).toMatchObject({ size: resigned.bytes.length, sha256: resigned.sha256 });
        expect(await collectBytes(replaced.body, replaced.size)).toEqual(resigned.bytes);
    });

    it("refuses unknown and withdrawn builds, members and credentials for other apps", async () => {
        const { context, admin, publisher, artifactId } = await server();
        const member = await seedMember(context, "member@example.com");
        expect(await refusal(readArtifactIpa(context, publisher, "art_unknown"))).toBe(
            "artifact.not-found",
        );
        expect(await refusal(readArtifactIpa(context, asPublisher(member), artifactId))).toBe(
            "auth.forbidden",
        );
        const automation = {
            kind: "automation" as const,
            credential: { id: "auc_1", appIds: ["app_other"], createdBy: admin.memberId },
        };
        expect(await refusal(readArtifactIpa(context, automation, artifactId))).toBe(
            "publication.app-not-in-scope",
        );
        await withdrawArtifact(context, admin, artifactId);
        expect(await refusal(readArtifactIpa(context, publisher, artifactId))).toBe(
            "artifact.not-found",
        );
    });
});
