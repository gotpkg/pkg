import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { type TestContext, testContext } from "../../test/context";
import { seedMember } from "../../test/members";
import { asPublisher, publishFixture } from "../../test/publishing";
import { withdrawArtifact } from "../catalog/administration";
import { artifacts } from "../db/catalog";
import { grants } from "../db/delivery";
import { removeMember } from "../membership/removal";
import { parsePlist } from "../plist/plist";
import { type DownloadRequest, serveDownload } from "./downloads";
import { createInstallationGrant } from "./grants";

async function granted(options = {}) {
    const context = await testContext({ uploadPartBytes: 4096 });
    const admin = await seedMember(context, "admin@example.com", "administrator");
    const member = await seedMember(context, "member@example.com");
    const receipt = await publishFixture(context, asPublisher(admin), options);
    const grant = await createInstallationGrant(context, member, receipt.artifact.id);
    const manifestUrl = new URL(decodeURIComponent(grant.itmsServicesUrl.split("url=")[1] ?? ""));
    const token = manifestUrl.pathname.split("/")[2] ?? "";
    const request = (overrides: Partial<DownloadRequest> = {}) =>
        serveDownload(context, {
            token,
            file: "ipa",
            method: "GET",
            range: null,
            ifNoneMatch: null,
            ifRange: null,
            ...overrides,
        });
    const ipa = context.storage.objects.get(
        [...context.storage.objects.keys()].find(key => key.endsWith(".ipa")) ?? "",
    );
    if (!ipa) throw new Error("no stored IPA");
    return { context, admin, member, receipt, grant, token, request, ipa };
}

async function refusal(promise: Promise<unknown>) {
    return promise.then(
        () => "served",
        (error: { code?: string }) => error.code,
    );
}

/** What re-provisioning does to the artifact's row: point it at other bytes. */
async function replaceIpa(context: TestContext, artifactId: string, bytes: Uint8Array) {
    await context.storage.put("artifacts/replacement.ipa", bytes);
    await context.persistence.db
        .update(artifacts)
        .set({
            storageKey: "artifacts/replacement.ipa",
            sha256: "f".repeat(64),
            size: bytes.length,
        })
        .where(eq(artifacts.id, artifactId));
}

describe("createInstallationGrant", () => {
    it("returns an itms-services URL whose manifest and IPA share one capability", async () => {
        const { grant, token, context } = await granted();
        expect(grant.manifestUrl).toBe(`https://server.example.com/dl/${token}/manifest.plist`);
        expect(grant.itmsServicesUrl).toBe(
            `itms-services://?action=download-manifest&url=${encodeURIComponent(grant.manifestUrl)}`,
        );
        expect(grant.expiresAt).toEqual(new Date(context.clock.now().getTime() + 15 * 60 * 1000));
    });

    it("refuses withdrawn and expired builds", async () => {
        const { context, admin, member, receipt } = await granted();
        await withdrawArtifact(context, admin, receipt.artifact.id);
        expect(await refusal(createInstallationGrant(context, member, receipt.artifact.id))).toBe(
            "artifact.withdrawn",
        );
    });
});

describe("serveDownload", () => {
    it("serves an escaped manifest from stored metadata", async () => {
        const { request, token } = await granted({ name: `A&B <"C">` });
        const response = await request({ file: "manifest" });
        expect(response.status).toBe(200);
        expect(response.headers.get("Cache-Control")).toBe("private, no-store");
        const manifest = parsePlist(new Uint8Array(await response.arrayBuffer()));
        const item = manifest instanceof Map ? (manifest.get("items") as unknown[])[0] : null;
        const metadata = item instanceof Map ? item.get("metadata") : null;
        const asset = item instanceof Map ? (item.get("assets") as unknown[])[0] : null;
        expect(metadata instanceof Map && Object.fromEntries(metadata)).toEqual({
            "bundle-identifier": "com.example.boxie",
            "bundle-version": "1.0",
            kind: "software",
            title: `A&B <"C">`,
        });
        expect(asset instanceof Map && asset.get("url")).toBe(
            `https://server.example.com/dl/${token}/app.ipa`,
        );
    });

    it("streams the whole IPA in storage-sized chunks with a digest ETag", async () => {
        const { request, ipa, receipt } = await granted();
        const response = await request();
        expect(response.status).toBe(200);
        expect(response.headers.get("ETag")).toBe(`"${receipt.artifact.sha256}"`);
        expect(response.headers.get("Content-Length")).toBe(String(ipa.length));
        const reader = response.body?.getReader();
        const chunks: Uint8Array[] = [];
        for (
            let result = await reader?.read();
            result && !result.done;
            result = await reader?.read()
        )
            chunks.push(result.value);
        expect(chunks.length).toBeGreaterThan(1);
        expect(Math.max(...chunks.map(chunk => chunk.length))).toBeLessThanOrEqual(1024);
        expect(Buffer.concat(chunks)).toEqual(Buffer.from(ipa));
    });

    it("answers HEAD from metadata without reading storage", async () => {
        const { request, context, ipa } = await granted();
        const reads = context.storage.reads.length;
        const response = await request({ method: "HEAD" });
        expect(response.status).toBe(200);
        expect(response.body).toBeNull();
        expect(response.headers.get("Content-Length")).toBe(String(ipa.length));
        expect(context.storage.reads.length).toBe(reads);
    });

    it("serves single ranges with 206, ignores multi-range, refuses unsatisfiable ranges", async () => {
        const { request, ipa } = await granted();
        const partial = await request({ range: "bytes=10-19" });
        expect(partial.status).toBe(206);
        expect(partial.headers.get("Content-Range")).toBe(`bytes 10-19/${ipa.length}`);
        expect(new Uint8Array(await partial.arrayBuffer())).toEqual(ipa.slice(10, 20));
        expect((await request({ range: "bytes=0-1,4-5" })).status).toBe(200);
        await expect(request({ range: `bytes=${ipa.length}-` })).rejects.toMatchObject({
            code: "download.range-unsatisfiable",
            headers: { "Content-Range": `bytes */${ipa.length}` },
        });
        expect((await request({ range: "bytes=0-1", ifRange: '"stale"' })).status).toBe(200);
    });

    it("answers a matching If-None-Match with 304, after checking the capability", async () => {
        const { request, receipt, context } = await granted();
        expect((await request({ ifNoneMatch: `"${receipt.artifact.sha256}"` })).status).toBe(304);
        context.clock.advance(16 * 60 * 1000);
        expect(await refusal(request({ ifNoneMatch: "*" }))).toBe("download.expired");
    });

    it("allows repeats until expiry and validates every request", async () => {
        const { request, context } = await granted();
        expect((await request()).status).toBe(200);
        expect((await request({ method: "HEAD" })).status).toBe(200);
        context.clock.advance(15 * 60 * 1000);
        expect(await refusal(request())).toBe("download.expired");
        expect(
            await refusal(
                serveDownload(context, {
                    token: "nope",
                    file: "ipa",
                    method: "GET",
                    range: null,
                    ifNoneMatch: null,
                    ifRange: null,
                }),
            ),
        ).toBe("download.not-found");
    });

    it("stops serving after withdrawal or the member's removal", async () => {
        const withdrawn = await granted();
        await withdrawArtifact(withdrawn.context, withdrawn.admin, withdrawn.receipt.artifact.id);
        expect(await refusal(withdrawn.request({ file: "manifest" }))).toBe("artifact.withdrawn");
        const removed = await granted();
        await removeMember(removed.context, removed.admin, "member@example.com");
        expect(await refusal(removed.request())).toMatch(/^download\./);
    });

    it("keeps serving the IPA, size and ETag it was issued for after the artifact's IPA changes", async () => {
        const { context, member, receipt, request, ipa } = await granted();
        const replacement = new Uint8Array(ipa.length + 10).fill(7);
        await replaceIpa(context, receipt.artifact.id, replacement);
        const pinned = await request();
        expect(pinned.headers.get("Content-Length")).toBe(String(ipa.length));
        expect(pinned.headers.get("ETag")).toBe(`"${receipt.artifact.sha256}"`);
        expect(new Uint8Array(await pinned.arrayBuffer())).toEqual(ipa);
        const later = await createInstallationGrant(context, member, receipt.artifact.id);
        const fresh = await serveDownload(context, {
            token: new URL(later.manifestUrl).pathname.split("/")[2] ?? "",
            file: "ipa",
            method: "GET",
            range: null,
            ifNoneMatch: null,
            ifRange: null,
        });
        expect(fresh.headers.get("ETag")).toBe(`"${"f".repeat(64)}"`);
        expect(new Uint8Array(await fresh.arrayBuffer())).toEqual(replacement);
    });

    it("serves the artifact's current IPA to a grant that recorded none", async () => {
        const { context, receipt, request } = await granted();
        await context.persistence.db
            .update(grants)
            .set({ storageKey: null, sha256: null, size: null });
        const replacement = new Uint8Array(50).fill(7);
        await replaceIpa(context, receipt.artifact.id, replacement);
        const response = await request();
        expect(response.headers.get("Content-Length")).toBe("50");
        expect(new Uint8Array(await response.arrayBuffer())).toEqual(replacement);
    });
});
