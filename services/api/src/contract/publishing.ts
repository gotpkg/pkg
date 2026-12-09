import type { FixtureIpaOptions } from "@gotpkg/server-core/testing";

import { buildFixtureIpa } from "@gotpkg/server-core/testing";

import type { Client } from "./server";

import { expectStatus, json } from "./server";

/** An app signed by a team other than the server's pkg team. */
export const APP_TEAM = "APPTEAM123";

/** One profile expiry for the whole run, so the same options always build the same bytes. */
const PROFILE_EXPIRES_AT = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);

export function fixtureIpa(options: Partial<FixtureIpaOptions> = {}): Uint8Array {
    return buildFixtureIpa({
        profileExpiresAt: PROFILE_EXPIRES_AT,
        teamId: APP_TEAM,
        bundleId: "com.example.boxie",
        name: "Boxie",
        version: "1.0",
        build: "1",
        ...options,
    });
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes.slice()));
    return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function contentDigest(bytes: Uint8Array): Promise<string> {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes.slice()));
    return `sha-256=:${btoa(String.fromCharCode(...digest))}:`;
}

export type UploadInfo = {
    id: string;
    partSize: number;
    partCount: number;
    receivedParts: number[];
    state: string;
};

export async function startUpload(
    publisher: Client,
    bytes: Uint8Array,
    idempotencyKey: string = crypto.randomUUID(),
) {
    return publisher.post("/api/uploads", {
        size: bytes.length,
        sha256: await sha256Hex(bytes),
        idempotencyKey,
    });
}

export async function putPart(
    publisher: Client,
    uploadId: string,
    partNumber: number,
    bytes: Uint8Array,
    digestOf = bytes,
) {
    return publisher.request("PUT", `/api/uploads/${uploadId}/parts/${partNumber}`, {
        body: bytes.slice(),
        headers: {
            "Content-Type": "application/octet-stream",
            "Content-Length": String(bytes.length),
            "Content-Digest": await contentDigest(digestOf),
        },
    });
}

/** Creates an upload and sends every part. */
export async function uploadAll(publisher: Client, bytes: Uint8Array): Promise<UploadInfo> {
    const created = await startUpload(publisher, bytes);
    expectStatus(created, 201);
    const upload = (await created.json()) as UploadInfo;
    for (let part = 1; part <= upload.partCount; part += 1) {
        const start = (part - 1) * upload.partSize;
        expectStatus(
            await putPart(
                publisher,
                upload.id,
                part,
                bytes.subarray(start, start + upload.partSize),
            ),
            200,
        );
    }
    return upload;
}

export type PublishOptions = {
    notes?: string;
    expectedCurrentArtifactId?: string | null;
    allowCompatibilityChanges?: boolean;
    groupIds?: string[];
};

export async function publication(
    publisher: Client,
    uploadId: string,
    options: PublishOptions = {},
) {
    return publisher.post(`/api/uploads/${uploadId}/publication`, {
        notes: options.notes ?? "Release notes",
        expectedCurrentArtifactId: options.expectedCurrentArtifactId ?? null,
        allowCompatibilityChanges: options.allowCompatibilityChanges ?? false,
        ...(options.groupIds === undefined ? {} : { groupIds: options.groupIds }),
    });
}

export type Receipt = {
    app: { id: string; teamId: string; bundleId: string; name: string };
    artifact: { id: string; sha256: string; size: number };
    outcome: "published" | "existing";
    current: { selected: boolean; artifactId: string | null };
    notifications: { state: string; recipients: number };
};

export type Release = { teamId: string; bundleId: string; version: string; build: string };

/** The current artifact a preflight reports for a release's app. */
export async function currentArtifactId(
    publisher: Client,
    release: Release,
): Promise<string | null> {
    const response = await publisher.post("/api/publishing/preflight", release);
    expectStatus(response, 200);
    const verdict = await json<{ currentArtifactId: string | null }>(response);
    return verdict.currentArtifactId;
}

/**
 * Builds a fixture IPA, uploads it and publishes it against the app's current artifact, as
 * `pkg server publish` does; returns the receipt and the bytes.
 */
export async function publish(
    publisher: Client,
    fixture: Partial<FixtureIpaOptions> = {},
    options: PublishOptions = {},
): Promise<Receipt & { bytes: Uint8Array }> {
    const bytes = fixtureIpa(fixture);
    const release = {
        teamId: fixture.teamId ?? APP_TEAM,
        bundleId: fixture.bundleId ?? "com.example.boxie",
        version: fixture.version ?? "1.0",
        build: fixture.build ?? "1",
    };
    const upload = await uploadAll(publisher, bytes);
    const expected =
        options.expectedCurrentArtifactId === undefined
            ? await currentArtifactId(publisher, release)
            : options.expectedCurrentArtifactId;
    const response = await publication(publisher, upload.id, {
        ...options,
        expectedCurrentArtifactId: expected,
    });
    if (response.status !== 200) {
        throw new Error(`Publication failed: ${response.status} ${await response.text()}`);
    }
    const receipt = await json<Receipt>(response);
    return { ...receipt, bytes };
}
