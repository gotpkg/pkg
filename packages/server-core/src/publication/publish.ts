import { and, eq } from "drizzle-orm";

import { appGroupIds } from "../access/app-groups";
import { ALL_MEMBERS } from "../access/rule";
import type { ServerContext } from "../context";
import { apps, artifacts, type StoredInspection } from "../db/catalog";
import { ServerError } from "../errors";
import {
    mayPublishTo,
    notInScope,
    type Publisher,
    requirePublisher,
} from "../publishing/publisher";
import { findUpload, stateOf, type UploadRow } from "../uploads/records";
import { parseVersion } from "../versions/version";
import { type PublicationReceipt, receiptFor } from "./receipt";
import { type PublicationAssessment, publicationProblems } from "./rules";
import { inspectUpload } from "./stage";
import { publishExisting, publishNew } from "./writes";

export type { PublicationReceipt } from "./receipt";

export interface PublicationInput {
    readonly notes: string;
    /** Replaces the app's catalog description; null or absent keeps it. */
    readonly description?: string | null;
    /** The current artifact the publisher last saw; null for none or a new app. */
    readonly expectedCurrentArtifactId: string | null;
    readonly allowCompatibilityChanges: boolean;
    /**
     * The groups that may download a new app instead of All members; empty for administrators
     * only. Only for an app the server does not have, and only from an administrator.
     */
    readonly groupIds?: readonly string[];
}

/**
 * Publishes a staged upload as an immutable artifact and selects it as current, compare-and-set
 * on the current artifact the publisher saw. The artifact, the selection and the notification
 * outbox rows are written in one atomic unit; any refusal leaves the upload staged and publishes
 * nothing. Repeating it, or publishing identical bytes and metadata again, returns the existing
 * artifact with outcome `existing` and changes nothing. A new app gets All members, or the groups
 * the input names; publishing to an app the server has never changes its groups.
 */
export async function publishUpload(
    context: ServerContext,
    publisher: Publisher,
    uploadId: string,
    input: PublicationInput,
): Promise<PublicationReceipt> {
    requirePublisher(publisher);
    if (input.groupIds !== undefined && publisher.kind === "automation") {
        throw new ServerError(
            "auth.forbidden",
            "Only administrators can choose an app's groups; automation credentials cannot.",
        );
    }
    const { limits } = context.config;
    if (
        input.notes.length > limits.releaseNotesMaxLength ||
        (input.description?.length ?? 0) > limits.appDescriptionMaxLength
    ) {
        throw new ServerError(
            "publication.text-too-long",
            `Notes may have ${limits.releaseNotesMaxLength} characters and a description ${limits.appDescriptionMaxLength}.`,
        );
    }
    for (let attempt = 0; attempt < 2; attempt++) {
        const upload = await findUpload(context, uploadId);
        if (upload.state === "published" && upload.artifactId) {
            return receiptFor(context, upload.artifactId, { published: false, recipients: 0 });
        }
        const state = stateOf(upload, context.clock.now());
        if (state === "expired")
            throw new ServerError("upload.expired", "The upload expired; start a new one.");
        if (state !== "staged") throw new ServerError("upload.closed", `The upload is ${state}.`);
        const inspection = await inspectUpload(context, upload);
        const receipt = await publishInspected(context, publisher, upload, inspection, input);
        if (receipt) return receipt;
    }
    throw currentChanged(null);
}

/** Resolves null when a concurrent change rejected the write; the caller decides again. */
async function publishInspected(
    context: ServerContext,
    publisher: Publisher,
    upload: UploadRow,
    inspection: StoredInspection,
    input: PublicationInput,
): Promise<PublicationReceipt | null> {
    const { db } = context.persistence;
    const [app] = await db
        .select()
        .from(apps)
        .where(and(eq(apps.teamId, inspection.teamId), eq(apps.bundleId, inspection.bundleId)));
    if (!mayPublishTo(publisher, app?.id ?? null)) throw notInScope();
    if (app && input.groupIds !== undefined) {
        throw new ServerError(
            "publication.existing-app-groups",
            "Groups can be chosen only when publishing a new app. Change this app's groups instead; publishing never changes them.",
        );
    }
    const releases = app
        ? await db.select().from(artifacts).where(eq(artifacts.appId, app.id))
        : [];
    const version = parseVersion(inspection.version);
    const build = parseVersion(inspection.build);
    if (!version || !build)
        throw new ServerError("ipa.metadata-invalid", "The app's version or build is not valid.");
    const baseline = releases.find(release => release.id === app?.currentArtifactId) ?? null;
    const assessment = publicationProblems({
        releases,
        candidate: {
            version,
            build,
            sha256: upload.sha256,
            compatibility: inspection.compatibility,
        },
        baseline: baseline?.compatibility ?? null,
        inScope: true,
    });
    const { existing } = assessment;
    if (existing?.sha256 === upload.sha256 && app)
        return publishExisting(context, upload, app, existing, input);
    refuseProblems(assessment, input);
    const currentArtifactId = app?.currentArtifactId ?? null;
    if (currentArtifactId !== input.expectedCurrentArtifactId)
        throw currentChanged(currentArtifactId);
    const groupIds = app
        ? []
        : await appGroupIds(context, inspection, input.groupIds ?? [ALL_MEMBERS.id]);
    return publishNew(context, publisher, upload, inspection, input, {
        app: app ?? null,
        replaced: baseline,
        groupIds,
        assessment,
        version,
        build,
    });
}

function refuseProblems(assessment: PublicationAssessment, input: PublicationInput): void {
    for (const problem of assessment.problems) {
        if (problem.code !== "publication.compatibility-change")
            throw new ServerError(problem.code, problem.detail);
        if (!input.allowCompatibilityChanges) {
            throw new ServerError(
                problem.code,
                `${problem.detail} Publish with allowCompatibilityChanges to accept it.`,
                {
                    facts: { compatibilityChanges: assessment.compatibilityChanges },
                },
            );
        }
        if (input.notes.trim() === "") {
            throw new ServerError(
                "publication.compatibility-notes-required",
                "Explain the compatibility change in the release notes.",
            );
        }
    }
}

function currentChanged(currentArtifactId: string | null): ServerError {
    return new ServerError(
        "publication.current-changed",
        "The app's current build changed since you looked. Check it, then publish again; the upload is still staged.",
        { facts: { currentArtifactId } },
    );
}
