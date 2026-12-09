import { eq } from "drizzle-orm";

import type { ServerContext } from "../context";
import { apps, artifacts } from "../db/catalog";

export interface PublicationReceipt {
    readonly app: {
        readonly id: string;
        readonly teamId: string;
        readonly bundleId: string;
        readonly name: string;
    };
    readonly release: {
        readonly version: string;
        readonly build: string;
        readonly notes: string;
        readonly publishedAt: Date;
    };
    readonly artifact: { readonly id: string; readonly sha256: string; readonly size: number };
    /** published: this request made the artifact. existing: it was already published; nothing changed. */
    readonly outcome: "published" | "existing";
    readonly current: { readonly selected: boolean; readonly artifactId: string | null };
    readonly notifications: { readonly state: "queued" | "none"; readonly recipients: number };
}

/** The receipt for an artifact, as published by this request or found already published. */
export async function receiptFor(
    context: ServerContext,
    artifactId: string,
    outcome: { readonly published: boolean; readonly recipients: number },
): Promise<PublicationReceipt> {
    const [row] = await context.persistence.db
        .select({ artifact: artifacts, app: apps })
        .from(artifacts)
        .innerJoin(apps, eq(apps.id, artifacts.appId))
        .where(eq(artifacts.id, artifactId));
    if (!row) throw new Error(`The published artifact ${artifactId} vanished.`);
    const { artifact, app } = row;
    return {
        app: { id: app.id, teamId: app.teamId, bundleId: app.bundleId, name: app.name },
        release: {
            version: artifact.version,
            build: artifact.build,
            notes: artifact.notes,
            publishedAt: artifact.publishedAt,
        },
        artifact: { id: artifact.id, sha256: artifact.sha256, size: artifact.size },
        outcome: outcome.published ? "published" : "existing",
        current: { selected: outcome.published, artifactId: app.currentArtifactId },
        notifications: {
            state: outcome.recipients > 0 ? "queued" : "none",
            recipients: outcome.recipients,
        },
    };
}
