import { and, eq, sql } from "drizzle-orm";

import type { ServerContext } from "../context";
import { auditReceipts } from "../db/membership";
import type { ReprovisionTarget } from "./target";

export interface ReprovisionReceipt {
    readonly app: {
        readonly id: string;
        readonly teamId: string;
        readonly bundleId: string;
        readonly name: string;
    };
    readonly artifact: {
        readonly id: string;
        readonly version: string;
        readonly build: string;
        readonly sha256: string;
        readonly size: number;
        readonly previousSha256: string;
        readonly profileExpiresAt: Date;
        readonly reprovisionedAt: Date;
    };
    /** reprovisioned: this request replaced the IPA. existing: the artifact already had it; nothing changed. */
    readonly outcome: "reprovisioned" | "existing";
    /** UDIDs of the app's own profile, compared without regard to case. */
    readonly devices: { readonly added: string[]; readonly removed: string[] };
    /** Members this request told that pkg is ready to install on one of their devices. */
    readonly membersEmailed: number;
}

/** What one re-provisioning changed; its audit receipt keeps it, so a repeat can report it. */
export interface Replacement {
    readonly uploadId: string;
    readonly previousSha256: string;
    readonly sha256: string;
    readonly size: number;
    readonly profileExpiresAt: string;
    readonly devicesAdded: string[];
    readonly devicesRemoved: string[];
}

export const reprovisionedAction = "artifact.reprovisioned";

export function receiptOf(
    { app, artifact }: ReprovisionTarget,
    replacement: Replacement,
    outcome: {
        readonly kind: ReprovisionReceipt["outcome"];
        readonly at: Date;
        readonly membersEmailed: number;
    },
): ReprovisionReceipt {
    return {
        app: { id: app.id, teamId: app.teamId, bundleId: app.bundleId, name: app.name },
        artifact: {
            id: artifact.id,
            version: artifact.version,
            build: artifact.build,
            sha256: replacement.sha256,
            size: replacement.size,
            previousSha256: replacement.previousSha256,
            profileExpiresAt: new Date(replacement.profileExpiresAt),
            reprovisionedAt: outcome.at,
        },
        outcome: outcome.kind,
        devices: { added: replacement.devicesAdded, removed: replacement.devicesRemoved },
        membersEmailed: outcome.membersEmailed,
    };
}

/**
 * The receipt for an upload that already re-provisioned this artifact, from its audit receipt;
 * for an upload whose IPA the artifact already had, one that says nothing changed.
 */
export async function existingReceipt(
    context: ServerContext,
    target: ReprovisionTarget,
    uploadId: string,
): Promise<ReprovisionReceipt> {
    const [audit] = await context.persistence.db
        .select()
        .from(auditReceipts)
        .where(
            and(
                eq(auditReceipts.action, reprovisionedAction),
                eq(auditReceipts.subject, target.artifact.id),
                sql`json_extract(${auditReceipts.details}, '$.uploadId') = ${uploadId}`,
            ),
        );
    const outcome = { kind: "existing", membersEmailed: 0 } as const;
    if (audit)
        return receiptOf(target, audit.details as unknown as Replacement, {
            ...outcome,
            at: audit.createdAt,
        });
    const { artifact } = target;
    const unchanged: Replacement = {
        uploadId,
        previousSha256: artifact.sha256,
        sha256: artifact.sha256,
        size: artifact.size,
        profileExpiresAt: artifact.profileExpiresAt.toISOString(),
        devicesAdded: [],
        devicesRemoved: [],
    };
    return receiptOf(target, unchanged, {
        ...outcome,
        at: artifact.reprovisionedAt ?? artifact.publishedAt,
    });
}

/** UDIDs the new list has that the old one lacks, and the reverse, compared without case. */
export function deviceChanges(
    before: readonly string[],
    after: readonly string[],
): { devicesAdded: string[]; devicesRemoved: string[] } {
    const missingFrom = (list: readonly string[]) => {
        const present = new Set(list.map(udid => udid.toUpperCase()));
        return (udid: string) => !present.has(udid.toUpperCase());
    };
    return {
        devicesAdded: after.filter(missingFrom(before)),
        devicesRemoved: before.filter(missingFrom(after)),
    };
}
