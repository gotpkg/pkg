import { describe, expect, it } from "vitest";

import { testContext } from "../../test/context";
import { seedMember } from "../../test/members";
import {
    boxieScheme,
    markInspectedBeforeSchemes,
    markUninspected,
} from "../../test/presence-schemes";
import { asPublisher, boxie, publishFixture, stageIpa } from "../../test/publishing";
import { reprovisionFixture } from "../../test/reprovisioning";
import { getApp, getArtifact } from "../catalog/apps";
import { buildFixtureIpa, type FixtureIpaOptions } from "../testing/fixtures/ipa";
import { reprovisionArtifact } from "./reprovision";

const udidA = "00008110-000A1B2C3D4E5F6A";
const udidB = "00008110-000B1B2C3D4E5F6B";
const withScheme = [[boxieScheme]];

async function server(urlSchemes?: string[][]) {
    const context = await testContext({ uploadPartBytes: 4096 });
    const admin = await seedMember(context, "admin@example.com", "administrator");
    const publisher = asPublisher(admin);
    const receipt = await publishFixture(context, publisher, { devices: [udidA], urlSchemes });
    const artifactId = receipt.artifact.id;
    const resign = (options: Partial<FixtureIpaOptions>) =>
        reprovisionFixture(context, publisher, artifactId, { devices: [udidA, udidB], ...options });
    const artifact = () => getArtifact(context, admin, artifactId);
    const resignInspectedBeforeSchemes = async (options: Partial<FixtureIpaOptions>) => {
        const bytes = buildFixtureIpa({ ...boxie, devices: [udidA, udidB], ...options });
        const uploadId = await stageIpa(context, publisher, bytes);
        await markInspectedBeforeSchemes(context, uploadId);
        return reprovisionArtifact(context, publisher, uploadId, { artifactId });
    };
    return { context, admin, receipt, artifactId, resign, resignInspectedBeforeSchemes, artifact };
}

async function refusal(promise: Promise<unknown>) {
    return promise.then(
        () => "reprovisioned",
        (error: { code?: string }) => error.code,
    );
}

describe("re-provisioning and presence schemes", () => {
    it("records the scheme of a build published before the server inspected schemes", async () => {
        const { context, artifactId, resign, artifact } = await server(withScheme);
        await markUninspected(context, artifactId);
        context.clock.advance(60_000);
        await resign({ urlSchemes: withScheme });
        expect(await artifact()).toMatchObject({
            presenceScheme: boxieScheme,
            presenceSchemeInspectedAt: context.clock.now(),
        });
    });

    it("records that a build published before the server inspected schemes lacks one", async () => {
        const { context, artifactId, resign, artifact } = await server();
        await markUninspected(context, artifactId);
        context.clock.advance(60_000);
        await resign({});
        expect(await artifact()).toMatchObject({
            presenceScheme: null,
            presenceSchemeInspectedAt: context.clock.now(),
        });
    });

    it("keeps an inspected build's scheme and records when it inspected it again", async () => {
        const { context, resign, artifact } = await server(withScheme);
        context.clock.advance(60_000);
        await resign({ urlSchemes: withScheme });
        expect(await artifact()).toMatchObject({
            presenceScheme: boxieScheme,
            presenceSchemeInspectedAt: context.clock.now(),
        });
    });

    it("refuses an upload that no longer registers the scheme an inspected build has", async () => {
        const { resign, artifact } = await server(withScheme);
        expect(await refusal(resign({}))).toBe("reprovision.mismatch");
        expect(await artifact()).toMatchObject({ presenceScheme: boxieScheme });
    });

    it("refuses an upload that registers the scheme an inspected build lacks", async () => {
        const { resign, artifact } = await server();
        expect(await refusal(resign({ urlSchemes: withScheme }))).toBe("reprovision.mismatch");
        expect(await artifact()).toMatchObject({ presenceScheme: null });
    });

    it("records the scheme from an upload whose stored inspection predates presence schemes", async () => {
        const { context, artifactId, resignInspectedBeforeSchemes, artifact } =
            await server(withScheme);
        await markUninspected(context, artifactId);
        context.clock.advance(60_000);
        await resignInspectedBeforeSchemes({ urlSchemes: withScheme });
        expect(await artifact()).toMatchObject({
            presenceScheme: boxieScheme,
            presenceSchemeInspectedAt: context.clock.now(),
        });
    });

    it("refuses an upload whose stored inspection predates presence schemes and that lost the scheme", async () => {
        const { resignInspectedBeforeSchemes, artifact } = await server(withScheme);
        expect(await refusal(resignInspectedBeforeSchemes({}))).toBe("reprovision.mismatch");
        expect(await artifact()).toMatchObject({ presenceScheme: boxieScheme });
    });

    it("lets an app say every release has the scheme once its only uninspected release is re-provisioned", async () => {
        const { context, admin, receipt, artifactId, resign } = await server(withScheme);
        await markUninspected(context, artifactId);
        const before = await getApp(context, admin, receipt.app.id);
        expect(before).toMatchObject({ allReleasesHavePresenceScheme: false });
        await resign({ urlSchemes: withScheme });
        expect(await getApp(context, admin, receipt.app.id)).toMatchObject({
            presenceScheme: boxieScheme,
            allReleasesHavePresenceScheme: true,
        });
    });
});
