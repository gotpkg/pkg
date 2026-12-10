import type { FixtureIpaOptions } from "@gotpkg/server-core/testing";

import { describe, expect, it } from "vitest";

import type { OpenServer } from "../index";
import type { Client, SignedIn } from "../server";

import { enroll, nextUdid } from "../devices";
import { PKG_BUNDLE_ID, PKG_TEAM_ID } from "../harness";
import { fixtureIpa, publish, sha256Hex, uploadAll } from "../publishing";
import { expectStatus, json } from "../server";

type ReprovisionReceipt = {
    app: { id: string; bundleId: string };
    artifact: {
        id: string;
        version: string;
        build: string;
        sha256: string;
        size: number;
        previousSha256: string;
        profileExpiresAt: string;
        reprovisionedAt: string;
    };
    outcome: string;
    devices: { added: string[]; removed: string[] };
    membersEmailed: number;
};

const service = { bundleId: "com.example.boxie.NotificationService" };

/** Uploads `fixture` signed again and asks the server to put it in place of the artifact's IPA. */
async function reprovision(
    publisher: Client,
    artifactId: string,
    fixture: Partial<FixtureIpaOptions>,
): Promise<{ response: Response; bytes: Uint8Array; uploadId: string }> {
    const bytes = fixtureIpa(fixture);
    const upload = await uploadAll(publisher, bytes);
    const response = await publisher.post(`/api/uploads/${upload.id}/reprovisioning`, {
        artifactId,
    });
    return { response, bytes, uploadId: upload.id };
}

async function ipaPath(member: SignedIn, artifactId: string): Promise<string> {
    const response = await member.browser.post(`/api/artifacts/${artifactId}/installation-grants`);
    expectStatus(response, 201);
    const { manifestUrl } = await json<{ manifestUrl: string }>(response);
    return new URL(manifestUrl).pathname.replace(/manifest\.plist$/, "app.ipa");
}

async function problemCode(response: Response): Promise<[number, string]> {
    return [response.status, (await json<{ code: string }>(response)).code];
}

export function reprovisioningCases(open: OpenServer): void {
    describe("re-provisioning", () => {
        it("replaces the current build's IPA in place, while earlier download links keep theirs", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const [first, second] = [nextUdid(), nextUdid()];
            const published = await publish(admin.browser, {
                devices: [first],
                extensions: [service],
            });
            const earlier = await ipaPath(admin, published.artifact.id);

            const resigned = { devices: [first, second], extensions: [service] };
            const { response, bytes, uploadId } = await reprovision(
                admin.browser,
                published.artifact.id,
                resigned,
            );
            expectStatus(response, 200);
            const receipt = await json<ReprovisionReceipt>(response);
            expect(receipt).toMatchObject({
                app: { id: published.app.id, bundleId: "com.example.boxie" },
                artifact: {
                    id: published.artifact.id,
                    version: "1.0",
                    build: "1",
                    sha256: await sha256Hex(bytes),
                    size: bytes.length,
                    previousSha256: published.artifact.sha256,
                },
                outcome: "reprovisioned",
                devices: { added: [second], removed: [] },
                membersEmailed: 0,
            });

            const old = await server.anonymous().get(earlier);
            expect(old.headers.get("Content-Length")).toBe(String(published.bytes.length));
            expect(new Uint8Array(await old.arrayBuffer())).toEqual(published.bytes);
            const fresh = await server.anonymous().get(await ipaPath(admin, published.artifact.id));
            expect(new Uint8Array(await fresh.arrayBuffer())).toEqual(bytes);

            const artifact = await admin.browser.get(`/api/artifacts/${published.artifact.id}`);
            expect(await json(artifact)).toMatchObject({
                sha256: receipt.artifact.sha256,
                provisionedDevices: [first, second],
                reprovisionedAt: receipt.artifact.reprovisionedAt,
            });

            const repeated = await admin.browser.post(`/api/uploads/${uploadId}/reprovisioning`, {
                artifactId: published.artifact.id,
            });
            expectStatus(repeated, 200);
            expect(await json(repeated)).toEqual({ ...receipt, outcome: "existing" });
        });

        it("refuses an IPA that is not the same build signed again, or a build that is not current", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const udid = nextUdid();
            const published = await publish(admin.browser, {
                devices: [udid],
                extensions: [service],
            });
            const artifactId = published.artifact.id;
            const refused = async (fixture: Partial<FixtureIpaOptions>, id = artifactId) =>
                problemCode((await reprovision(admin.browser, id, fixture)).response);

            expect(await refused({ devices: [udid], extensions: [service], build: "2" })).toEqual([
                422,
                "reprovision.mismatch",
            ]);
            expect(
                await refused({
                    devices: [udid],
                    extensions: [service],
                    entitlements: { "aps-environment": "development" },
                }),
            ).toEqual([422, "reprovision.compatibility-change"]);
            expect(
                await refused({
                    devices: [udid, nextUdid()],
                    extensions: [{ ...service, devices: [udid] }],
                }),
            ).toEqual([422, "reprovision.devices-inconsistent"]);
            expect(
                await refused({
                    devices: [udid],
                    extensions: [
                        {
                            ...service,
                            entitlements: {
                                "com.apple.security.application-groups": ["group.boxie"],
                            },
                        },
                    ],
                }),
            ).toEqual([422, "reprovision.compatibility-change"]);
            expect(
                await refused({
                    devices: [udid],
                    extensions: [{ ...service, profileExpiresAt: new Date(Date.now() - 60_000) }],
                }),
            ).toEqual([422, "ipa.profile-expired"]);
            expect(await refused({ devices: [udid] }, "art_unknown")).toEqual([
                404,
                "artifact.not-found",
            ]);

            await publish(admin.browser, { devices: [udid], extensions: [service], build: "2" });
            expect(await refused({ devices: [udid, nextUdid()], extensions: [service] })).toEqual([
                409,
                "artifact.not-current",
            ]);
        });

        it("downloads a build's IPA for re-signing, to administrators and credentials for its app", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const member = await server.member(admin, "sam@example.test");
            const published = await publish(admin.browser);
            const other = await publish(admin.browser, { bundleId: "com.example.other" });
            const path = `/api/artifacts/${published.artifact.id}/ipa`;

            const response = await admin.browser.get(path);
            expect(response.status).toBe(200);
            expect(response.headers.get("Content-Type")).toBe("application/octet-stream");
            expect(response.headers.get("Cache-Control")).toBe("private, no-store");
            expect(response.headers.get("Content-Length")).toBe(String(published.bytes.length));
            expect(new Uint8Array(await response.arrayBuffer())).toEqual(published.bytes);

            expect(await problemCode(await member.browser.get(path))).toEqual([
                403,
                "auth.forbidden",
            ]);
            const created = await admin.browser.post("/api/automation-credentials", {
                name: "Mac",
                expiresInDays: 1,
                appIds: [other.app.id],
            });
            const { secret } = await json<{ secret: string }>(created);
            expect(await problemCode(await server.bearer(secret).get(path))).toEqual([
                403,
                "publication.app-not-in-scope",
            ]);
            const scoped = await server
                .bearer(secret)
                .get(`/api/artifacts/${other.artifact.id}/ipa`);
            expect(scoped.status).toBe(200);
            await scoped.arrayBuffer();

            await admin.browser.post(`/api/artifacts/${published.artifact.id}/withdrawal`);
            expect(await problemCode(await admin.browser.get(path))).toEqual([
                404,
                "artifact.not-found",
            ]);
        });

        it("emails a member once when pkg's current build first covers their device", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const sam = await server.member(admin, "sam@example.test");
            const kim = await server.member(admin, "kim@example.test");
            const [udid, ready] = [nextUdid(), nextUdid()];
            await enroll(server, sam, { udid });
            const pkg = { teamId: PKG_TEAM_ID, bundleId: PKG_BUNDLE_ID, name: "pkg" };
            const published = await publish(admin.browser, { ...pkg, devices: [ready] });
            // Kim's device was ready as soon as it was enrolled: the current build already had it.
            await enroll(server, kim, { udid: ready });
            const before = {
                sam: server.emailsTo("sam@example.test").length,
                kim: server.emailsTo("kim@example.test").length,
            };

            const covered = await reprovision(admin.browser, published.artifact.id, {
                ...pkg,
                devices: [udid, ready],
            });
            expectStatus(covered.response, 200);
            expect((await json<ReprovisionReceipt>(covered.response)).membersEmailed).toBe(1);
            expect(server.emailsTo("sam@example.test")).toHaveLength(before.sam + 1);
            expect(server.emailsTo("kim@example.test")).toHaveLength(before.kim);
            const message = server.lastEmailTo("sam@example.test");
            expect(message.subject).toMatch(/^pkg is ready to install on /);
            expect(message.text).toContain("https://server.test");

            const again = await reprovision(admin.browser, published.artifact.id, {
                ...pkg,
                devices: [udid, ready, nextUdid()],
            });
            expect((await json<ReprovisionReceipt>(again.response)).membersEmailed).toBe(0);
            expect(server.emailsTo("sam@example.test")).toHaveLength(before.sam + 1);
        });
    });
}
