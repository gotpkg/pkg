import { createHash, randomUUID } from "node:crypto";

import { buildFixtureIpa } from "@gotpkg/server-core/testing";
import type { APIRequestContext } from "@playwright/test";

export interface FixtureRelease {
    name: string;
    bundleId: string;
    version: string;
    build: string;
    notes?: string;
    /** The UDIDs the build's profile lists; the fixture's own device by default. */
    devices?: string[];
}

async function json<T>(response: Awaited<ReturnType<APIRequestContext["get"]>>): Promise<T> {
    if (!response.ok()) {
        throw new Error(
            `${response.url()} answered ${response.status()}: ${await response.text()}`,
        );
    }
    return (await response.json()) as T;
}

/**
 * Publishes a tiny generated IPA through the server's own publishing API, as `pkg server publish`
 * would: upload, parts, then publication against the app's current build. `api` must carry an
 * administrator's session.
 */
export async function publishFixture(
    api: APIRequestContext,
    teamId: string,
    release: FixtureRelease,
): Promise<{ appId: string; artifactId: string }> {
    const ipa = buildFixtureIpa({ teamId, ...release });
    const sha256 = createHash("sha256").update(ipa).digest("hex");
    const preflight = await json<{ currentArtifactId: string | null }>(
        await api.post("/api/publishing/preflight", {
            data: {
                teamId,
                bundleId: release.bundleId,
                version: release.version,
                build: release.build,
            },
        }),
    );
    const upload = await json<{ id: string; partSize: number; partCount: number }>(
        await api.post("/api/uploads", {
            data: { size: ipa.byteLength, sha256, idempotencyKey: randomUUID() },
        }),
    );
    for (let part = 1; part <= upload.partCount; part += 1) {
        const bytes = ipa.subarray((part - 1) * upload.partSize, part * upload.partSize);
        const digest = createHash("sha256").update(bytes).digest("base64");
        await json(
            await api.put(`/api/uploads/${upload.id}/parts/${part}`, {
                data: Buffer.from(bytes),
                headers: {
                    "content-type": "application/octet-stream",
                    "content-digest": `sha-256=:${digest}:`,
                },
            }),
        );
    }
    const receipt = await json<{ app: { id: string }; artifact: { id: string } }>(
        await api.post(`/api/uploads/${upload.id}/publication`, {
            data: {
                notes: release.notes ?? `Build ${release.build}.`,
                expectedCurrentArtifactId: preflight.currentArtifactId,
                allowCompatibilityChanges: false,
            },
        }),
    );
    return { appId: receipt.app.id, artifactId: receipt.artifact.id };
}
