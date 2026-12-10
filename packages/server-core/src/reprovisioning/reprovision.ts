import type { ServerContext } from "../context";
import type { StoredInspection } from "../db/catalog";
import { inspectUpload } from "../publication/stage";
import { type Publisher, requirePublisher } from "../publishing/publisher";
import { findStagedUpload, findUpload, type UploadRow } from "../uploads/records";
import { refuseDifferences } from "./differences";
import { emailPkgReady } from "./pkg-ready";
import { existingReceipt, receiptOf, type ReprovisionReceipt } from "./receipt";
import { keepIdenticalIpa, replaceArtifactIpa } from "./replace";
import { notCurrent, readTarget, refuseNotCurrent, type ReprovisionTarget } from "./target";

export type { ReprovisionReceipt } from "./receipt";

export interface ReprovisionRequest {
    /** The app's current artifact, whose IPA the upload replaces. */
    readonly artifactId: string;
}

/**
 * Replaces the IPA of an app's current build with an upload of the same build signed again, in
 * one guarded atomic write: the artifact keeps its ID, version and build, and no new-build
 * notification is queued. Grants issued before keep serving the IPA they were issued for. When
 * the build is pkg's, members whose device it now covers are emailed once. Repeating it returns
 * outcome `existing`.
 */
export async function reprovisionArtifact(
    context: ServerContext,
    publisher: Publisher,
    uploadId: string,
    request: ReprovisionRequest,
): Promise<ReprovisionReceipt> {
    requirePublisher(publisher);
    for (let attempt = 0; attempt < 2; attempt++) {
        const upload = await findUpload(context, uploadId);
        if (upload.state === "published" && upload.artifactId === request.artifactId) {
            const target = await readTarget(context, publisher, request.artifactId);
            return existingReceipt(context, target, upload.id);
        }
        await findStagedUpload(context, uploadId);
        const target = await readTarget(context, publisher, request.artifactId);
        refuseNotCurrent(target);
        const inspection = await inspectUpload(context, upload);
        refuseDifferences(target, inspection);
        const receipt = await replaceOnce(context, publisher, upload, target, inspection);
        if (receipt) return receipt;
    }
    throw notCurrent();
}

/** Resolves null when a concurrent change rejected the write; the caller decides again. */
async function replaceOnce(
    context: ServerContext,
    publisher: Publisher,
    upload: UploadRow,
    target: ReprovisionTarget,
    inspection: StoredInspection,
): Promise<ReprovisionReceipt | null> {
    if (upload.sha256 === target.artifact.sha256) {
        const kept = await keepIdenticalIpa(context, upload, target.artifact.id);
        return kept ? existingReceipt(context, target, upload.id) : null;
    }
    const replacement = await replaceArtifactIpa(context, publisher, upload, target, inspection);
    if (!replacement) return null;
    const build = {
        teamId: target.app.teamId,
        bundleId: target.app.bundleId,
        provisionedDevices: inspection.provisionedDevices,
        extensions: inspection.extensions ?? null,
    };
    const membersEmailed = await emailPkgReady(context, build, target.artifact);
    return receiptOf(target, replacement, {
        kind: "reprovisioned",
        at: context.clock.now(),
        membersEmailed,
    });
}
