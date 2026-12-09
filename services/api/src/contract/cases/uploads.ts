import { uploadParts } from "@gotpkg/server-core/db";
import {
    fixtureEntitlements,
    fixtureExecutable,
    fixtureIpaEntries,
    buildZip,
    xmlPlist,
} from "@gotpkg/server-core/testing";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import type { OpenServer } from "../index";
import type { UploadInfo } from "../publishing";
import type { TestServer } from "../server";

import {
    APP_TEAM,
    contentDigest,
    fixtureIpa,
    publication,
    publish,
    putPart,
    startUpload,
    uploadAll,
} from "../publishing";
import { json } from "../server";

const ICLOUD = { "com.apple.developer.icloud-container-identifiers": ["iCloud.com.example.boxie"] };
const BOXIE = {
    teamId: APP_TEAM,
    bundleId: "com.example.boxie",
    name: "Boxie",
    version: "1.0",
    build: "1",
};

export function uploadCases(open: OpenServer): void {
    describe("uploads and publication", () => {
        it("resumes an interrupted multipart upload and publishes once", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const partSize = server.harness.context.config.limits.uploadPartBytes;
            const bytes = withPadding(fixtureIpa(), partSize + 1000);
            const created = await startUpload(admin.browser, bytes, "resume-key");
            expect(created.status).toBe(201);
            const upload = await json<UploadInfo>(created);
            expect(upload).toMatchObject({ partSize, partCount: 2, receivedParts: [] });

            expect(
                (await putPart(admin.browser, upload.id, 1, bytes.subarray(0, partSize))).status,
            ).toBe(200);
            const again = await startUpload(admin.browser, bytes, "resume-key");
            expect(again.status).toBe(200);
            expect(await again.json()).toMatchObject({ id: upload.id, receivedParts: [1] });

            const missing = await publication(admin.browser, upload.id);
            expect(missing.status).toBe(409);
            expect(await missing.json()).toMatchObject({ code: "upload.parts-missing" });

            expect(
                (await putPart(admin.browser, upload.id, 1, bytes.subarray(0, partSize))).status,
            ).toBe(200);
            const conflicting = bytes.slice(0, partSize);
            conflicting[0] = (conflicting[0] ?? 0) ^ 0xff;
            const conflict = await putPart(admin.browser, upload.id, 1, conflicting);
            expect(conflict.status).toBe(409);
            expect(await conflict.json()).toMatchObject({ code: "upload.part-conflict" });

            expect(
                (await putPart(admin.browser, upload.id, 2, bytes.subarray(partSize))).status,
            ).toBe(200);
            const published = await publication(admin.browser, upload.id);
            expect(published.status).toBe(200);
            expect(await published.json()).toMatchObject({
                outcome: "published",
                notifications: { state: "none" },
            });
            const repeated = await publication(admin.browser, upload.id);
            expect(await repeated.json()).toMatchObject({ outcome: "existing" });
        });

        it("refuses parts that do not match their digest or length", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const bytes = fixtureIpa();
            const upload = await json<UploadInfo>(await startUpload(admin.browser, bytes));
            const wrongDigest = await putPart(
                admin.browser,
                upload.id,
                1,
                bytes,
                new Uint8Array([1, 2, 3]),
            );
            expect(wrongDigest.status).toBe(422);
            expect(await wrongDigest.json()).toMatchObject({ code: "upload.part-digest-mismatch" });
            const short = bytes.subarray(0, bytes.length - 1);
            const wrongLength = await putPart(admin.browser, upload.id, 1, short);
            expect(wrongLength.status).toBe(422);
            const outOfRange = await putPart(admin.browser, upload.id, 2, bytes);
            expect(outOfRange.status).toBe(422);
            const noDigest = await admin.browser.request(
                "PUT",
                `/api/uploads/${upload.id}/parts/1`,
                {
                    body: bytes.slice(),
                    headers: {
                        "Content-Type": "application/octet-stream",
                        "Content-Length": String(bytes.length),
                    },
                },
            );
            expect(noDigest.status).toBe(400);
        });

        it("refuses an upload whose bytes do not match the declared digest", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const bytes = fixtureIpa();
            const created = await admin.browser.post("/api/uploads", {
                size: bytes.length,
                sha256: "ab".repeat(32),
                idempotencyKey: "lie",
            });
            const upload = await json<UploadInfo>(created);
            expect((await putPart(admin.browser, upload.id, 1, bytes)).status).toBe(200);
            const refused = await publication(admin.browser, upload.id);
            expect(refused.status).toBe(422);
            expect(await refused.json()).toMatchObject({ code: "upload.digest-mismatch" });
        });

        it("treats an idempotency key reused for other content as a conflict", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            expect((await startUpload(admin.browser, fixtureIpa(), "same-key")).status).toBe(201);
            const conflict = await startUpload(
                admin.browser,
                fixtureIpa({ build: "2" }),
                "same-key",
            );
            expect(conflict.status).toBe(409);
            expect(await conflict.json()).toMatchObject({ code: "upload.idempotency-conflict" });
            const tooLarge = await admin.browser.post("/api/uploads", {
                size: server.harness.context.config.limits.ipaMaxBytes + 1,
                sha256: "0".repeat(64),
                idempotencyKey: "big",
            });
            expect(tooLarge.status).toBe(413);
        });

        it("refuses reused and older version/build pairs", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            await publish(admin.browser, { version: "1.2", build: "10" });
            const same = await publish(admin.browser, { version: "1.2", build: "10" });
            expect(same.outcome).toBe("existing");

            const differentBytes = await uploadAll(
                admin.browser,
                fixtureIpa({ version: "1.2", build: "10", minimumOS: "18.0" }),
            );
            const reused = await publication(admin.browser, differentBytes.id, {
                expectedCurrentArtifactId: same.artifact.id,
            });
            expect(reused.status).toBe(409);
            expect(await reused.json()).toMatchObject({ code: "publication.version-build-reused" });

            const older = await uploadAll(
                admin.browser,
                fixtureIpa({ version: "1.10", build: "9" }),
            );
            const newer = await publication(admin.browser, older.id, {
                expectedCurrentArtifactId: same.artifact.id,
            });
            expect(newer.status).toBe(200);

            const lower = await uploadAll(
                admin.browser,
                fixtureIpa({ version: "1.9", build: "99" }),
            );
            const refused = await publication(admin.browser, lower.id, {
                expectedCurrentArtifactId: null,
            });
            expect(refused.status).toBe(409);
            expect(await refused.json()).toMatchObject({ code: "publication.not-newer" });
        });

        it("leaves an upload staged when the current build changed meanwhile", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const first = await publish(admin.browser);
            const staged = await uploadAll(admin.browser, fixtureIpa({ build: "3" }));
            await publish(admin.browser, { build: "2" });
            const conflict = await publication(admin.browser, staged.id, {
                expectedCurrentArtifactId: first.artifact.id,
            });
            expect(conflict.status).toBe(409);
            expect(await conflict.json()).toMatchObject({ code: "publication.current-changed" });
            expect(
                await (await admin.browser.get(`/api/uploads/${staged.id}`)).json(),
            ).toMatchObject({ state: "staged" });
        });

        it("refuses compatibility changes unless allowed and explained", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const first = await publish(admin.browser, {
                entitlements: {
                    ...ICLOUD,
                    "com.apple.developer.icloud-container-environment": "Development",
                },
            });
            const changed = await uploadAll(
                admin.browser,
                fixtureIpa({
                    build: "2",
                    entitlements: {
                        "com.apple.developer.icloud-container-environment": "Production",
                    },
                }),
            );
            const refused = await publication(admin.browser, changed.id, {
                expectedCurrentArtifactId: first.artifact.id,
            });
            expect(refused.status).toBe(409);
            expect(await refused.json()).toMatchObject({
                code: "publication.compatibility-change",
            });
            const allowed = await publication(admin.browser, changed.id, {
                expectedCurrentArtifactId: first.artifact.id,
                allowCompatibilityChanges: true,
                notes: "Moves iCloud data to the Production environment.",
            });
            expect(allowed.status).toBe(200);
        });

        it("refuses unsafe and oversized archives without publishing anything", async () => {
            const server = await open({ limits: { zipMaxEntries: 20 } });
            const admin = await server.bootstrapAdministrator();
            const cases: [Uint8Array, string][] = [
                [
                    buildZip([
                        ...fixtureIpaEntries(BOXIE),
                        { name: "../evil", data: new Uint8Array(1) },
                    ]),
                    "ipa.unsafe-path",
                ],
                [
                    buildZip([
                        ...fixtureIpaEntries(BOXIE),
                        ...Array.from({ length: 30 }, (_, index) => ({ name: `f${index}` })),
                    ]),
                    "ipa.limits-exceeded",
                ],
                [
                    buildZip(
                        fixtureIpaEntries(BOXIE).map(entry =>
                            entry.name.endsWith("/Boxie")
                                ? {
                                      ...entry,
                                      data: fixtureExecutable({
                                          entitlements: xmlPlist(fixtureEntitlements(BOXIE)),
                                          platform: 7,
                                      }),
                                  }
                                : entry,
                        ),
                    ),
                    "ipa.simulator",
                ],
                [
                    buildZip(
                        fixtureIpaEntries(BOXIE).filter(
                            entry => !entry.name.endsWith("embedded.mobileprovision"),
                        ),
                    ),
                    "ipa.unsigned",
                ],
                [
                    fixtureIpa({ profileExpiresAt: new Date(Date.now() - 1000) }),
                    "ipa.profile-expired",
                ],
            ];
            for (const [bytes, code] of cases) {
                const upload = await uploadAll(admin.browser, bytes);
                const refused = await publication(admin.browser, upload.id);
                expect(refused.status, code).toBe(422);
                expect(await refused.json(), code).toMatchObject({ code });
            }
            const apps = await json<{ items: unknown[] }>(await admin.browser.get("/api/apps"));
            expect(apps.items).toHaveLength(0);
        });

        it("refuses metadata beyond the server's limits", async () => {
            const server = await open({ limits: { ipaMetadataMaxBytes: 200 } });
            const admin = await server.bootstrapAdministrator();
            const upload = await uploadAll(admin.browser, fixtureIpa());
            const refused = await publication(admin.browser, upload.id);
            expect(refused.status).toBe(422);
            expect(await refused.json()).toMatchObject({ code: "ipa.limits-exceeded" });
        });

        it("stores a part once while another request for it is told to retry", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const bytes = fixtureIpa();
            const upload = await json<UploadInfo>(await startUpload(admin.browser, bytes));
            const { promise: released, resolve: release } = Promise.withResolvers<void>();
            let started = false;
            const held = new ReadableStream<Uint8Array>({
                async pull(controller) {
                    if (!started) {
                        started = true;
                        controller.enqueue(bytes.slice(0, 1));
                        return;
                    }
                    await released;
                    controller.enqueue(bytes.slice(1));
                    controller.close();
                },
            });
            const first = admin.browser.request("PUT", `/api/uploads/${upload.id}/parts/1`, {
                body: held,
                headers: {
                    "Content-Type": "application/octet-stream",
                    "Content-Length": String(bytes.length),
                    "Content-Digest": await contentDigest(bytes),
                },
            });
            await partClaimed(server, upload.id);

            const second = await putPart(admin.browser, upload.id, 1, bytes);
            expect(second.status).toBe(409);
            expect(second.headers.get("Retry-After")).toBe("5");
            expect(await second.json()).toMatchObject({ code: "upload.part-in-progress" });

            release();
            expect((await first).status).toBe(200);
            expect((await putPart(admin.browser, upload.id, 1, bytes)).status).toBe(200);
            expect((await publication(admin.browser, upload.id)).status).toBe(200);
        });

        it("aborts a staged upload", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const bytes = fixtureIpa();
            const upload = await json<UploadInfo>(await startUpload(admin.browser, bytes));
            expect((await admin.browser.delete(`/api/uploads/${upload.id}`)).status).toBe(204);
            expect(
                await (await admin.browser.get(`/api/uploads/${upload.id}`)).json(),
            ).toMatchObject({ state: "aborted" });
            const refused = await putPart(admin.browser, upload.id, 1, bytes);
            expect(refused.status).toBe(409);
        });
    });
}

/**
 * Waits until a request holds the claim on an upload's part, read from the server's database the
 * way the server records it, so the next request deterministically finds it in progress.
 */
async function partClaimed(server: TestServer, uploadId: string): Promise<void> {
    const { db } = server.harness.context.persistence;
    for (let attempt = 0; attempt < 500; attempt++) {
        const claims = await db
            .select()
            .from(uploadParts)
            .where(and(eq(uploadParts.uploadId, uploadId), eq(uploadParts.tag, "")));
        if (claims.length > 0) return;
        await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error("No request claimed the part.");
}

/** The IPA followed by a ZIP comment-free padding entry, to reach a size that needs two parts. */
function withPadding(ipa: Uint8Array, size: number): Uint8Array {
    if (ipa.length >= size) {
        return ipa;
    }
    return buildZip([
        ...fixtureIpaEntries(BOXIE),
        { name: "Payload/Boxie.app/padding.bin", data: new Uint8Array(size - ipa.length) },
    ]);
}
