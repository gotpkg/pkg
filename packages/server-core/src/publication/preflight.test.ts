import { describe, expect, it } from "vitest";

import { testContext } from "../../test/context";
import { seedMember } from "../../test/members";
import { asPublisher, publishFixture } from "../../test/publishing";
import { preflightPublication } from "./preflight";

describe("preflightPublication", () => {
    it("reports the app's state and every problem without changing anything", async () => {
        const context = await testContext({ uploadPartBytes: 4096 });
        const publisher = asPublisher(
            await seedMember(context, "admin@example.com", "administrator"),
        );
        const fresh = await preflightPublication(context, publisher, {
            teamId: "ABCDE12345",
            bundleId: "com.example.boxie",
            version: "1.0",
            build: "1",
        });
        expect(fresh).toMatchObject({
            appId: null,
            newestRelease: null,
            currentArtifactId: null,
            existingArtifact: null,
            problems: [],
        });
        expect(fresh.limits).toEqual({
            maxSize: 4 * 1024 ** 3,
            partSize: 4096,
            uploadExpiresInSeconds: 86_400,
            maxArtworkSize: 5 * 1024 * 1024,
        });
        const published = await publishFixture(context, publisher, { build: "5" });
        const verdict = await preflightPublication(context, publisher, {
            teamId: "ABCDE12345",
            bundleId: "com.example.boxie",
            version: "1.0",
            build: "5",
            sha256: "0".repeat(64),
        });
        expect(verdict).toMatchObject({
            appId: published.app.id,
            newestRelease: { version: "1.0", build: "5" },
            currentArtifactId: published.artifact.id,
            existingArtifact: { id: published.artifact.id, sha256: published.artifact.sha256 },
            problems: [{ code: "publication.version-build-reused" }],
        });
        const older = await preflightPublication(context, publisher, {
            teamId: "ABCDE12345",
            bundleId: "com.example.boxie",
            version: "1.0",
            build: "4",
        });
        expect(older.problems.map(problem => problem.code)).toEqual(["publication.not-newer"]);
        await expect(
            preflightPublication(context, publisher, {
                teamId: "T",
                bundleId: "b",
                version: "1.0b",
                build: "1",
            }),
        ).rejects.toMatchObject({ code: "request.invalid" });
    });

    it("compares entitlement lists as sets, whatever order the client reports them in", async () => {
        const context = await testContext({ uploadPartBytes: 4096 });
        const publisher = asPublisher(
            await seedMember(context, "admin@example.com", "administrator"),
        );
        const groups = ["ABCDE12345.com.example.boxie", "ABCDE12345.dev.gotpkg.pkg.updates"];
        await publishFixture(context, publisher, {
            build: "5",
            entitlements: { "keychain-access-groups": groups },
        });
        const candidate = {
            icloudContainers: [],
            icloudEnvironment: null,
            apsEnvironment: null,
            appGroups: [],
            associatedDomains: [],
        };
        const reordered = await preflightPublication(context, publisher, {
            teamId: "ABCDE12345",
            bundleId: "com.example.boxie",
            version: "1.0",
            build: "6",
            compatibility: { ...candidate, keychainAccessGroups: [...groups].reverse() },
        });
        expect(reordered.compatibilityChanges).toEqual([]);
        expect(reordered.problems).toEqual([]);
        const narrowed = await preflightPublication(context, publisher, {
            teamId: "ABCDE12345",
            bundleId: "com.example.boxie",
            version: "1.0",
            build: "6",
            compatibility: { ...candidate, keychainAccessGroups: [groups[0]!] },
        });
        expect(narrowed.compatibilityChanges).toEqual([
            { kind: "keychain-access-groups", previous: groups, current: [groups[0]] },
        ]);
    });
});
