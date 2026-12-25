import { describe, expect, it } from "vitest";

import { testContext } from "../../test/context";
import { seedMember } from "../../test/members";
import { boxieScheme, markUninspected } from "../../test/presence-schemes";
import { asPublisher, publishFixture } from "../../test/publishing";
import type { FixtureIpaOptions } from "../testing/fixtures/ipa";
import { withdrawArtifact } from "./administration";
import { getApp, listApps } from "./apps";

const withScheme: Partial<FixtureIpaOptions> = { urlSchemes: [[boxieScheme]] };
const day = 24 * 60 * 60 * 1000;

async function server() {
    const context = await testContext({ uploadPartBytes: 4096 });
    const admin = await seedMember(context, "admin@example.com", "administrator");
    const member = await seedMember(context, "member@example.com");
    const publisher = asPublisher(admin);
    const release = async (build: string, options: Partial<FixtureIpaOptions> = {}) => {
        const app = (await listApps(context, admin, {})).items[0];
        return publishFixture(
            context,
            publisher,
            { build, ...options },
            { expectedCurrentArtifactId: app?.current?.id ?? null },
        );
    };
    return { context, admin, member, release };
}

describe("catalog presence schemes", () => {
    it("gives an app its current build's scheme", async () => {
        const { context, member, release } = await server();
        const { app } = await release("1", withScheme);
        expect(await getApp(context, member, app.id)).toMatchObject({
            presenceScheme: boxieScheme,
        });
    });

    it("gives an app no scheme when its current build does not register it, though an older one does", async () => {
        const { context, member, release } = await server();
        await release("1", withScheme);
        const { app } = await release("2");
        expect(await getApp(context, member, app.id)).toMatchObject({
            presenceScheme: null,
            allReleasesHavePresenceScheme: false,
        });
    });

    it("gives an app without a current build no scheme", async () => {
        const { context, admin, member, release } = await server();
        const { app, artifact } = await release("1", withScheme);
        await withdrawArtifact(context, admin, artifact.id);
        expect(await getApp(context, member, app.id)).toMatchObject({ presenceScheme: null });
    });

    it("says every release has the scheme when each was inspected and registers it", async () => {
        const { context, member, release } = await server();
        await release("1", withScheme);
        const { app } = await release("2", withScheme);
        expect(await getApp(context, member, app.id)).toMatchObject({
            allReleasesHavePresenceScheme: true,
        });
    });

    it("counts every release whether or not one is current", async () => {
        const { context, admin, member, release } = await server();
        const { app, artifact } = await release("1", withScheme);
        await withdrawArtifact(context, admin, artifact.id);
        expect(await getApp(context, member, app.id)).toMatchObject({
            allReleasesHavePresenceScheme: true,
        });
    });

    it("does not say every release has the scheme while a withdrawn one lacks it", async () => {
        const { context, admin, member, release } = await server();
        const first = await release("1");
        const { app } = await release("2", withScheme);
        await withdrawArtifact(context, admin, first.artifact.id);
        expect(await getApp(context, member, app.id)).toMatchObject({
            presenceScheme: boxieScheme,
            allReleasesHavePresenceScheme: false,
        });
    });

    it("does not say every release has the scheme while an expired one lacks it", async () => {
        const { context, member, release } = await server();
        await release("1", {
            profileExpiresAt: new Date(context.clock.now().getTime() + day),
        });
        const { app } = await release("2", withScheme);
        context.clock.advance(2 * day);
        expect(await getApp(context, member, app.id)).toMatchObject({
            presenceScheme: boxieScheme,
            allReleasesHavePresenceScheme: false,
        });
    });

    it("does not say every release has the scheme while one was never inspected", async () => {
        const { context, member, release } = await server();
        const first = await release("1", withScheme);
        const { app } = await release("2", withScheme);
        await markUninspected(context, first.artifact.id);
        expect(await getApp(context, member, app.id)).toMatchObject({
            presenceScheme: boxieScheme,
            allReleasesHavePresenceScheme: false,
        });
    });

    it("lists apps with the same scheme facts as it shows one", async () => {
        const { context, member, release } = await server();
        await release("1");
        await release("2", withScheme);
        expect((await listApps(context, member, {})).items).toMatchObject([
            { presenceScheme: boxieScheme, allReleasesHavePresenceScheme: false },
        ]);
    });
});
