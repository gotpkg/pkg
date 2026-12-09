import { describe, expect, it } from "vitest";

import type { OpenServer } from "../index";
import type { Client, TestServer } from "../server";

import { publish } from "../publishing";
import { json } from "../server";

type Grant = { itmsServicesUrl: string; manifestUrl: string; expiresAt: string };

async function grantFor(
    member: Client,
    artifactId: string,
): Promise<{ manifest: string; ipa: string }> {
    const response = await member.post(`/api/artifacts/${artifactId}/installation-grants`);
    expect(response.status).toBe(201);
    const grant = await json<Grant>(response);
    const manifest = new URL(grant.manifestUrl).pathname;
    return { manifest, ipa: manifest.replace(/manifest\.plist$/, "app.ipa") };
}

async function installer(server: TestServer) {
    return server.anonymous();
}

export function downloadCases(open: OpenServer): void {
    describe("downloads", () => {
        it("serves the manifest and the IPA to a capability, with ranges and private caching", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const receipt = await publish(admin.browser, {
                name: "Box & <Co>",
                bundleId: "com.example.box",
            });
            const paths = await grantFor(admin.browser, receipt.artifact.id);
            const client = await installer(server);

            const manifest = await client.get(paths.manifest);
            expect(manifest.status).toBe(200);
            expect(manifest.headers.get("Content-Type")).toContain("xml");
            expect(manifest.headers.get("Cache-Control")).toBe("private, no-store");
            const xml = await manifest.text();
            expect(xml).toContain("Box &amp; &lt;Co&gt;");
            expect(xml).toContain(`${paths.ipa}</string>`);
            expect(xml).toContain("com.example.box");

            const head = await client.request("HEAD", paths.ipa);
            expect(head.status).toBe(200);
            expect(head.headers.get("Content-Length")).toBe(String(receipt.bytes.length));
            expect(head.headers.get("Accept-Ranges")).toBe("bytes");
            const etag = head.headers.get("ETag");
            expect(etag).toContain(receipt.artifact.sha256);

            const whole = await client.get(paths.ipa);
            expect(new Uint8Array(await whole.arrayBuffer())).toEqual(receipt.bytes);

            const range = await client.get(paths.ipa, { Range: "bytes=0-9" });
            expect(range.status).toBe(206);
            expect(range.headers.get("Content-Range")).toBe(`bytes 0-9/${receipt.bytes.length}`);
            expect(new Uint8Array(await range.arrayBuffer())).toEqual(
                receipt.bytes.subarray(0, 10),
            );

            const suffix = await client.get(paths.ipa, { Range: "bytes=-5" });
            expect(new Uint8Array(await suffix.arrayBuffer())).toEqual(
                receipt.bytes.subarray(receipt.bytes.length - 5),
            );

            const beyond = await client.get(paths.ipa, {
                Range: `bytes=${receipt.bytes.length + 10}-`,
            });
            expect(beyond.status).toBe(416);
            expect(beyond.headers.get("Content-Range")).toBe(`bytes */${receipt.bytes.length}`);

            const malformed = await client.get(paths.ipa, { Range: "bytes=banana" });
            expect(malformed.status).toBe(400);

            const multi = await client.get(paths.ipa, { Range: "bytes=0-1,4-5" });
            expect(multi.status).toBe(200);

            const conditional = await client.get(paths.ipa, { "If-None-Match": etag ?? "" });
            expect(conditional.status).toBe(304);
        });

        it("allows repeated requests until expiry and checks the capability every time", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const member = await server.member(admin, "dl@example.test");
            const receipt = await publish(admin.browser);
            const paths = await grantFor(member.browser, receipt.artifact.id);
            const client = await installer(server);
            expect((await client.get(paths.ipa)).status).toBe(200);
            expect((await client.get(paths.ipa)).status).toBe(200);

            server.harness.clock.advance(15 * 60 * 1000 + 1000);
            const expired = await client.get(paths.manifest);
            expect(expired.status).toBe(410);
            expect(await expired.json()).toMatchObject({ code: "download.expired" });
            expect((await client.request("HEAD", paths.ipa)).status).toBe(410);
        });

        it("stops a grant when the build is withdrawn or the member removed", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const member = await server.member(admin, "gone@example.test");
            const receipt = await publish(admin.browser);
            const memberPaths = await grantFor(member.browser, receipt.artifact.id);
            await admin.browser.delete("/api/members/gone%40example.test");
            expect((await server.anonymous().get(memberPaths.ipa)).status).toBe(404);

            const adminPaths = await grantFor(admin.browser, receipt.artifact.id);
            await admin.browser.post(`/api/artifacts/${receipt.artifact.id}/withdrawal`);
            const withdrawn = await server.anonymous().get(adminPaths.ipa);
            expect(withdrawn.status).toBe(410);
            expect(await withdrawn.clone().json()).toMatchObject({ code: "artifact.withdrawn" });
            expect(withdrawn.headers.get("Cache-Control")).toBe("private, no-store");
        });

        it("answers an unknown capability with a problem, never a redirect", async () => {
            const server = await open();
            const response = await server.browser().get("/dl/not-a-token/app.ipa");
            expect(response.status).toBe(404);
            expect(response.headers.get("Location")).toBeNull();
            expect(response.headers.get("Content-Type")).toContain("application/problem+json");
            expect(await response.text()).not.toContain("not-a-token");
        });
    });
}
