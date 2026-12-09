import { describe, expect, it } from "vitest";

import type { OpenServer } from "../index";

import { pngWithText } from "../images";
import { publish } from "../publishing";
import { json } from "../server";

type App = {
    id: string;
    current: { id: string; provisionedDevices: string[] | null } | null;
    caller: { lastRequest: { artifactId: string } | null };
};

export function catalogCases(open: OpenServer): void {
    describe("catalog", () => {
        it("lists published apps and their builds to members", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const member = await server.member(admin, "viewer@example.test");
            const first = await publish(admin.browser);
            const second = await publish(admin.browser, { build: "2" });
            expect(second.current).toEqual({ selected: true, artifactId: second.artifact.id });

            const apps = await json<{ items: App[]; nextCursor: string | null }>(
                await member.browser.get("/api/apps"),
            );
            expect(apps.items).toHaveLength(1);
            expect(apps.items[0]?.current?.id).toBe(second.artifact.id);
            expect(apps.items[0]?.current?.provisionedDevices).toBeNull();

            const releases = await json<{ items: { id: string }[] }>(
                await member.browser.get(`/api/apps/${first.app.id}/releases`),
            );
            expect(releases.items.map(release => release.id)).toEqual([
                second.artifact.id,
                first.artifact.id,
            ]);

            const asAdmin = await json<{ provisionedDevices: string[] | null }>(
                await admin.browser.get(`/api/artifacts/${first.artifact.id}`),
            );
            expect(asAdmin.provisionedDevices).toEqual(["00008110-000A1B2C3D4E5F6A"]);
            expect((await member.browser.get(`/api/apps/${first.app.id}/artwork`)).status).toBe(
                404,
            );
            expect((await member.browser.get("/api/apps/app_missing")).status).toBe(404);
        });

        it("paginates with an opaque cursor and caps the page size", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            for (const bundle of ["a", "b", "c"]) {
                await publish(admin.browser, {
                    bundleId: `com.example.${bundle}`,
                    name: bundle.toUpperCase(),
                });
            }
            const first = await json<{ items: { id: string }[]; nextCursor: string | null }>(
                await admin.browser.get("/api/apps?limit=2"),
            );
            expect(first.items).toHaveLength(2);
            expect(first.nextCursor).not.toBeNull();
            const rest = await json<{ items: { id: string }[]; nextCursor: string | null }>(
                await admin.browser.get(
                    `/api/apps?limit=2&cursor=${encodeURIComponent(first.nextCursor ?? "")}`,
                ),
            );
            expect(rest.items).toHaveLength(1);
            expect(rest.nextCursor).toBeNull();
            expect((await admin.browser.get("/api/apps?limit=1000")).status).toBe(200);
            const bad = await admin.browser.get("/api/apps?cursor=not-a-cursor");
            expect(bad.status).toBe(400);
            expect(await bad.json()).toMatchObject({ code: "pagination.invalid-cursor" });
        });

        it("selects the current build only if it has not changed", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const first = await publish(admin.browser);
            const second = await publish(admin.browser, { build: "2" });
            const stale = await admin.browser.put(`/api/apps/${first.app.id}/current`, {
                artifactId: first.artifact.id,
                expectedCurrentArtifactId: first.artifact.id,
            });
            expect(stale.status).toBe(409);
            expect(await stale.json()).toMatchObject({ code: "app.current-changed" });
            const results = await Promise.all(
                [first.artifact.id, second.artifact.id].map(artifactId =>
                    admin.browser.put(`/api/apps/${first.app.id}/current`, {
                        artifactId,
                        expectedCurrentArtifactId: second.artifact.id,
                    }),
                ),
            );
            expect(results.filter(response => response.status === 200)).toHaveLength(1);
        });

        it("records an installation request and refuses grants for withdrawn builds", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const member = await server.member(admin, "installer@example.test");
            const receipt = await publish(admin.browser);
            const granted = await member.browser.post(
                `/api/artifacts/${receipt.artifact.id}/installation-grants`,
            );
            expect(granted.status).toBe(201);
            const grant = await json<{
                itmsServicesUrl: string;
                manifestUrl: string;
                expiresAt: string;
            }>(granted);
            expect(grant.itmsServicesUrl).toBe(
                `itms-services://?action=download-manifest&url=${encodeURIComponent(grant.manifestUrl)}`,
            );
            const app = await json<App>(await member.browser.get(`/api/apps/${receipt.app.id}`));
            expect(app.caller.lastRequest?.artifactId).toBe(receipt.artifact.id);

            const withdrawn = await admin.browser.post(
                `/api/artifacts/${receipt.artifact.id}/withdrawal`,
            );
            expect(withdrawn.status).toBe(200);
            expect(await withdrawn.json()).toMatchObject({ state: "withdrawn" });
            const refused = await member.browser.post(
                `/api/artifacts/${receipt.artifact.id}/installation-grants`,
            );
            expect(refused.status).toBe(410);
            expect(await refused.json()).toMatchObject({ code: "artifact.withdrawn" });
        });

        it("refuses profile images over the size and dimension limits, judging format by content", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const put = (bytes: Uint8Array, type: string) =>
                admin.browser.request("PUT", "/api/me/image", {
                    body: bytes.slice(),
                    headers: { "Content-Type": type, "Content-Length": String(bytes.length) },
                });
            const huge = await pngWithText(`Comment\u0000${"x".repeat(2 * 1024 * 1024)}`);
            const tooLarge = await put(huge, "image/png");
            expect(tooLarge.status).toBe(413);
            expect(await tooLarge.json()).toMatchObject({ code: "image.too-large" });

            const wide = await put(await pngWithText(undefined, 1025, 1024), "image/png");
            expect(wide.status).toBe(422);
            expect(await wide.json()).toMatchObject({ code: "image.dimensions-too-large" });

            const pngLabelledJpeg = await put(await pngWithText(), "image/jpeg");
            expect(pngLabelledJpeg.status).toBe(200);
            const me = await json<{ imageUrl: string }>(pngLabelledJpeg);
            const stored = await admin.browser.get(new URL(me.imageUrl).pathname);
            expect(stored.headers.get("Content-Type")).toBe("image/png");
            expect((await put(await pngWithText(), "image/gif")).status).toBe(415);
        });

        it("serves profile images only to members, without metadata", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const png = await pngWithText();
            const put = await admin.browser.request("PUT", "/api/me/image", {
                body: png,
                headers: { "Content-Type": "image/png", "Content-Length": String(png.length) },
            });
            expect(put.status).toBe(200);
            const me = await json<{ imageUrl: string | null }>(put);
            expect(me.imageUrl).not.toBeNull();
            const image = await admin.browser.get(new URL(me.imageUrl ?? "").pathname);
            expect(image.status).toBe(200);
            expect(image.headers.get("Content-Type")).toBe("image/png");
            const stored = new TextDecoder("latin1").decode(await image.arrayBuffer());
            expect(stored).not.toContain("tEXt");
            expect(stored).not.toContain("taken at home");
            expect((await server.anonymous().get(new URL(me.imageUrl ?? "").pathname)).status).toBe(
                401,
            );

            const notAnImage = await admin.browser.request("PUT", "/api/me/image", {
                body: new TextEncoder().encode("not an image"),
                headers: { "Content-Type": "image/png", "Content-Length": "12" },
            });
            expect(notAnImage.status).toBe(415);
            expect(await notAnImage.json()).toMatchObject({ code: "image.unsupported-type" });
            const removed = await admin.browser.delete("/api/me/image");
            expect(await removed.json()).toMatchObject({ imageUrl: null, initials: "AA" });
        });
    });
}
