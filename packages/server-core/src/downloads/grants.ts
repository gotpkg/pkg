import { and, eq, sql } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";

import { memberAppAccess } from "../access/rule";
import { artifactState, type ArtifactRow } from "../catalog/artifacts";
import type { ActiveMember, ServerContext } from "../context";
import { artifacts } from "../db/catalog";
import { grants, installationRequests } from "../db/delivery";
import { ServerError } from "../errors";
import type { AtomicStatement } from "../ports";
import { hashSecret, newId, newSecret } from "../tokens";

export interface InstallationGrant {
    readonly artifactId: string;
    /** Hand it to iOS. It carries a download capability: never log or share it. */
    readonly itmsServicesUrl: string;
    readonly manifestUrl: string;
    readonly expiresAt: Date;
}

export function downloadUrls(origin: string, token: string) {
    const manifestUrl = `${origin}/dl/${token}/manifest.plist`;
    return {
        manifestUrl,
        ipaUrl: `${origin}/dl/${token}/app.ipa`,
        itmsServicesUrl: `itms-services://?action=download-manifest&url=${encodeURIComponent(manifestUrl)}`,
    };
}

export function refuseUnavailable(artifact: ArtifactRow, now: Date): void {
    const state = artifactState(artifact, now);
    if (state === "withdrawn")
        throw new ServerError("artifact.withdrawn", "This build was withdrawn.");
    if (state === "expired")
        throw new ServerError("artifact.expired", "This build's provisioning profile has expired.");
}

/**
 * A short-lived capability to download one artifact, and the record that the member asked to
 * install it. Only the token's hash is stored. The grant pins the IPA the artifact has when the
 * grant is written, read inside that write, so re-provisioning never switches its bytes and
 * never leaves it pinning an IPA already replaced.
 */
export async function grantStatements(
    context: ServerContext,
    grant: {
        readonly artifact: ArtifactRow;
        readonly memberId: string;
        readonly source: "catalog" | "update";
    },
): Promise<{ grant: InstallationGrant; statements: AtomicStatement[] }> {
    const { db } = context.persistence;
    const current = (column: SQLiteColumn) =>
        sql`(select ${column} from ${artifacts} where ${artifacts.id} = ${grant.artifact.id})`;
    const token = newSecret(context.random);
    const now = context.clock.now();
    const expiresAt = new Date(now.getTime() + context.config.limits.grantLifetimeMs);
    const urls = downloadUrls(context.config.public.origin, token);
    return {
        grant: {
            artifactId: grant.artifact.id,
            itmsServicesUrl: urls.itmsServicesUrl,
            manifestUrl: urls.manifestUrl,
            expiresAt,
        },
        statements: [
            db.insert(grants).values({
                tokenHash: await hashSecret(context.sha256, token),
                artifactId: grant.artifact.id,
                memberId: grant.memberId,
                storageKey: current(artifacts.storageKey),
                sha256: current(artifacts.sha256),
                size: current(artifacts.size),
                createdAt: now,
                expiresAt,
            }),
            db.insert(installationRequests).values({
                id: newId(context.random, "req"),
                memberId: grant.memberId,
                appId: grant.artifact.appId,
                artifactId: grant.artifact.id,
                source: grant.source,
                requestedAt: now,
            }),
        ],
    };
}

/**
 * A grant for an available build, from the catalog. Not evidence of installation. A build of an
 * app the member may not access answers as a missing one.
 */
export async function createInstallationGrant(
    context: ServerContext,
    member: ActiveMember,
    artifactId: string,
): Promise<InstallationGrant> {
    const [artifact] = await context.persistence.db
        .select()
        .from(artifacts)
        .where(
            and(eq(artifacts.id, artifactId), memberAppAccess(member.memberId, artifacts.appId)),
        );
    if (!artifact) throw new ServerError("artifact.not-found", "No build has this ID.");
    refuseUnavailable(artifact, context.clock.now());
    const issued = await grantStatements(context, {
        artifact,
        memberId: member.memberId,
        source: "catalog",
    });
    await context.persistence.atomic(issued.statements);
    return issued.grant;
}
