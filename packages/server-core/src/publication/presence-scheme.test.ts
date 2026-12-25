import { describe, expect, it } from "vitest";

import { testContext } from "../../test/context";
import { seedMember } from "../../test/members";
import {
    boxieScheme,
    markInspectedBeforeSchemes,
    markUninspected,
} from "../../test/presence-schemes";
import { asPublisher, boxie, publishFixture, stageIpa } from "../../test/publishing";
import { getArtifact } from "../catalog/apps";
import { buildFixtureIpa } from "../testing/fixtures/ipa";
import { publishUpload } from "./publish";

/** `pkg-` and the SHA-256 of `com.Example.Boxie`, as written. */
const capitalizedScheme = "pkg-ac218def04761c66744210e1c9b18277b700be84eccf6ade1676db0a193fefae";
/** `pkg-` and the SHA-256 of `dev.gotpkg.pkg`. */
const pkgScheme = "pkg-a752fe98f65ee65275ebddab416cd05286d64c31f810df176aabcb55dafca7bf";

const input = { notes: "", expectedCurrentArtifactId: null, allowCompatibilityChanges: false };

async function server() {
    const context = await testContext({ uploadPartBytes: 4096 });
    const admin = await seedMember(context, "admin@example.com", "administrator");
    return { context, admin, publisher: asPublisher(admin) };
}

async function publishedScheme(urlSchemes: string[][] | undefined, bundleId = boxie.bundleId) {
    const { context, admin, publisher } = await server();
    const receipt = await publishFixture(context, publisher, { bundleId, urlSchemes });
    const artifact = await getArtifact(context, admin, receipt.artifact.id);
    return { artifact, now: context.clock.now() };
}

describe("presence-scheme inspection at publication", () => {
    it("records the scheme and when it inspected it for a build that registers its computed scheme", async () => {
        const { artifact, now } = await publishedScheme([[boxieScheme]]);
        expect(artifact).toMatchObject({
            presenceScheme: boxieScheme,
            presenceSchemeInspectedAt: now,
        });
    });

    it("records only when it inspected a build that registers no URL scheme", async () => {
        const { artifact, now } = await publishedScheme(undefined);
        expect(artifact).toMatchObject({ presenceScheme: null, presenceSchemeInspectedAt: now });
    });

    it("finds the scheme in any of the app's URL types", async () => {
        const { artifact } = await publishedScheme([["boxie"], ["boxie-auth", boxieScheme]]);
        expect(artifact).toMatchObject({ presenceScheme: boxieScheme });
    });

    it("does not take another bundle identifier's scheme for the app's own", async () => {
        const { artifact, now } = await publishedScheme([[pkgScheme]]);
        expect(artifact).toMatchObject({ presenceScheme: null, presenceSchemeInspectedAt: now });
    });

    it("hashes the bundle identifier as written, capitals included", async () => {
        const { artifact } = await publishedScheme([[capitalizedScheme]], "com.Example.Boxie");
        expect(artifact).toMatchObject({ presenceScheme: capitalizedScheme });
    });

    it("does not take the lowercased bundle identifier's scheme for the app's own", async () => {
        const { artifact, now } = await publishedScheme([[boxieScheme]], "com.Example.Boxie");
        expect(artifact).toMatchObject({ presenceScheme: null, presenceSchemeInspectedAt: now });
    });

    it("inspects an upload whose stored inspection predates presence schemes", async () => {
        const { context, admin, publisher } = await server();
        const uploadId = await stageIpa(
            context,
            publisher,
            buildFixtureIpa({ ...boxie, urlSchemes: [[boxieScheme]] }),
        );
        await markInspectedBeforeSchemes(context, uploadId);
        const receipt = await publishUpload(context, publisher, uploadId, input);
        expect(await getArtifact(context, admin, receipt.artifact.id)).toMatchObject({
            presenceScheme: boxieScheme,
            presenceSchemeInspectedAt: context.clock.now(),
        });
    });

    it("does not inspect an artifact published before the server did when publication is repeated", async () => {
        const { context, admin, publisher } = await server();
        const uploadId = await stageIpa(
            context,
            publisher,
            buildFixtureIpa({ ...boxie, urlSchemes: [[boxieScheme]] }),
        );
        const first = await publishUpload(context, publisher, uploadId, input);
        await markUninspected(context, first.artifact.id);
        const again = await publishUpload(context, publisher, uploadId, input);
        expect(again.outcome).toBe("existing");
        expect(await getArtifact(context, admin, first.artifact.id)).toMatchObject({
            presenceScheme: null,
            presenceSchemeInspectedAt: null,
        });
    });

    it("does not inspect an artifact published before the server did when its bytes come again in another upload", async () => {
        const { context, admin, publisher } = await server();
        const bytes = buildFixtureIpa({ ...boxie, urlSchemes: [[boxieScheme]] });
        const first = await publishUpload(
            context,
            publisher,
            await stageIpa(context, publisher, bytes),
            input,
        );
        await markUninspected(context, first.artifact.id);
        const again = await publishUpload(
            context,
            publisher,
            await stageIpa(context, publisher, bytes),
            input,
        );
        expect(again).toMatchObject({ outcome: "existing", artifact: first.artifact });
        expect(await getArtifact(context, admin, first.artifact.id)).toMatchObject({
            presenceScheme: null,
            presenceSchemeInspectedAt: null,
        });
    });
});
