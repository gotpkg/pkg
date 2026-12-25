import { eq, sql } from "drizzle-orm";

import { assignGroups } from "../access/app-groups";
import { auditStatement } from "../audit";
import type { ServerContext } from "../context";
import { apps, artifacts, type StoredInspection, uploads } from "../db/catalog";
import { ServerError } from "../errors";
import { enqueuePublication, queuedRecipients } from "../notifications/enqueue";
import { commit, guard } from "../persistence/atomic";
import { type Publisher, publisherActor } from "../publishing/publisher";
import { emailPkgReady, type ReplacedBuild } from "../reprovisioning/pkg-ready";
import { newId } from "../tokens";
import type { UploadRow } from "../uploads/records";
import { discardUploadBytes } from "../uploads/uploads";
import type { PublicationInput } from "./publish";
import { type PublicationReceipt, receiptFor } from "./receipt";
import type { PublicationAssessment } from "./rules";

// The atomic writes that end a publication. Each resolves null when a concurrent change made
// its guards fail, so nothing was written and the caller decides again.

type AppRow = typeof apps.$inferSelect;

/** Identical bytes already published: the upload resolves to that artifact; nothing else changes. */
export async function publishExisting(
    context: ServerContext,
    upload: UploadRow,
    app: AppRow,
    existing: { readonly id: string; readonly notes: string },
    input: PublicationInput,
): Promise<PublicationReceipt | null> {
    const sameDescription = input.description == null || input.description === app.description;
    if (existing.notes !== input.notes || !sameDescription) {
        throw new ServerError(
            "publication.metadata-conflict",
            "These bytes were already published with different notes or description.",
        );
    }
    const { db } = context.persistence;
    const committed = await commit(context.persistence, [
        guard(
            db,
            sql`exists (select 1 from ${uploads} where ${uploads.id} = ${upload.id} and ${uploads.state} = 'staged')`,
        ),
        db
            .update(uploads)
            .set({ state: "published", artifactId: existing.id })
            .where(eq(uploads.id, upload.id)),
    ]);
    if (!committed) return null;
    try {
        await discardUploadBytes(context, upload);
    } catch {
        // The publication stands; maintenance deletes these unused bytes on a later run.
    }
    return receiptFor(context, existing.id, { published: false, recipients: 0 });
}

/** What publication decided for a new artifact. */
export interface NewPublication {
    readonly app: AppRow | null;
    /** The app's current build, which the new one replaces. */
    readonly replaced: ReplacedBuild | null;
    /** The groups a new app gets; unused when the app exists. */
    readonly groupIds: readonly string[];
    readonly assessment: PublicationAssessment;
    readonly version: { readonly key: string };
    readonly build: { readonly key: string };
}

export async function publishNew(
    context: ServerContext,
    publisher: Publisher,
    upload: UploadRow,
    inspection: StoredInspection,
    input: PublicationInput,
    decision: NewPublication,
): Promise<PublicationReceipt | null> {
    const { db } = context.persistence;
    const now = context.clock.now();
    const appId = decision.app?.id ?? newId(context.random, "app");
    const artifactId = newId(context.random, "art");
    const committed = await commit(context.persistence, [
        guard(
            db,
            sql`exists (select 1 from ${uploads} where ${uploads.id} = ${upload.id} and ${uploads.state} = 'staged' and ${uploads.artifactId} is null)`,
        ),
        decision.app
            ? guard(
                  db,
                  sql`exists (select 1 from ${apps} where ${apps.id} = ${appId} and ${apps.currentArtifactId} is ${input.expectedCurrentArtifactId})`,
              )
            : db.insert(apps).values({
                  id: appId,
                  teamId: inspection.teamId,
                  bundleId: inspection.bundleId,
                  name: inspection.name,
                  description: input.description ?? null,
                  createdAt: now,
                  updatedAt: now,
              }),
        ...(decision.app
            ? []
            : [
                  ...assignGroups(context, appId, decision.groupIds),
                  auditStatement(context, {
                      action: "app.groups-changed",
                      actor: publisherActor(publisher),
                      subject: appId,
                      details: { groupIds: decision.groupIds, previous: [] },
                  }),
              ]),
        db.insert(artifacts).values(
            artifactValues(publisher, upload, inspection, input, decision, {
                appId,
                artifactId,
                now,
            }),
        ),
        db
            .update(apps)
            .set({
                currentArtifactId: artifactId,
                name: inspection.name,
                ...(input.description == null ? {} : { description: input.description }),
                ...(upload.artworkKey ? { artworkKey: upload.artworkKey } : {}),
                updatedAt: now,
            })
            .where(eq(apps.id, appId)),
        db.update(uploads).set({ state: "published", artifactId }).where(eq(uploads.id, upload.id)),
        enqueuePublication(context, { appId, artifactId }),
        auditStatement(context, {
            action: "artifact.published",
            actor: publisherActor(publisher),
            subject: artifactId,
            details: {
                appId,
                version: inspection.version,
                build: inspection.build,
                sha256: upload.sha256,
            },
        }),
    ]);
    if (!committed) return null;
    if (upload.artworkKey && decision.app?.artworkKey)
        await context.storage.delete(decision.app.artworkKey);
    const recipients = await queuedRecipients(context, artifactId);
    const build = { ...inspection, extensions: inspection.extensions ?? null };
    await emailPkgReady(context, build, decision.replaced);
    return receiptFor(context, artifactId, { published: true, recipients });
}

function artifactValues(
    publisher: Publisher,
    upload: UploadRow,
    inspection: StoredInspection,
    input: PublicationInput,
    decision: Pick<NewPublication, "assessment" | "version" | "build">,
    ids: { readonly appId: string; readonly artifactId: string; readonly now: Date },
): typeof artifacts.$inferInsert {
    return {
        id: ids.artifactId,
        appId: ids.appId,
        sha256: upload.sha256,
        size: upload.size,
        version: inspection.version,
        versionKey: decision.version.key,
        build: inspection.build,
        buildKey: decision.build.key,
        name: inspection.name,
        minimumOS: inspection.minimumOS,
        supportedDevices: inspection.supportedDevices,
        signingMode: inspection.signingMode,
        profileExpiresAt: new Date(inspection.profileExpiresAt),
        compatibility: inspection.compatibility,
        compatibilityChanges: decision.assessment.compatibilityChanges,
        provisionedDevices: inspection.provisionedDevices,
        extensions: inspection.extensions ?? null,
        signingCertificates: inspection.signingCertificates ?? null,
        notes: input.notes,
        storageKey: upload.storageKey,
        publishedAt: ids.now,
        publishedBy: publisherActor(publisher),
        presenceScheme: inspection.presenceScheme ?? null,
        presenceSchemeInspectedAt: inspection.presenceScheme === undefined ? null : ids.now,
    };
}
