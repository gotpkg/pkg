import { eq } from "drizzle-orm";

import { artifactState } from "../catalog/artifacts";
import type { ServerContext } from "../context";
import { apps, artifacts } from "../db/catalog";
import { ServerError } from "../errors";
import { mayPublishTo, notInScope, type Publisher } from "../publishing/publisher";
import { type CurrentBuild, coveredDevices } from "./coverage";

type AppRow = typeof apps.$inferSelect;
type ArtifactRow = typeof artifacts.$inferSelect;

/** An app's current, available build: its artifact, and the certificates its profile allows. */
export interface Release {
    readonly build: CurrentBuild;
    /** Uppercase hexadecimal serial numbers; null for a build published before they were read. */
    readonly signingCertificates: readonly string[] | null;
}

function release(app: AppRow, artifact: ArtifactRow): Release {
    return {
        build: {
            appId: app.id,
            teamId: app.teamId,
            bundleId: app.bundleId,
            name: app.name,
            artifactId: artifact.id,
            version: artifact.version,
            build: artifact.build,
            sha256: artifact.sha256,
            size: artifact.size,
            signingMode: artifact.signingMode,
            profileExpiresAt: artifact.profileExpiresAt,
            provisionedDevices: artifact.provisionedDevices,
            extensions: artifact.extensions,
            covered: coveredDevices(artifact),
        },
        signingCertificates: artifact.signingCertificates,
    };
}

const isCurrentAndAvailable = (context: ServerContext, app: AppRow, artifact: ArtifactRow) =>
    app.currentArtifactId === artifact.id &&
    artifactState(artifact, context.clock.now()) === "available";

/** The app's current, available build, for a publisher who may publish the app. */
export async function appRelease(
    context: ServerContext,
    publisher: Publisher,
    appId: string,
): Promise<Release> {
    const { db } = context.persistence;
    const [app] = await db.select().from(apps).where(eq(apps.id, appId));
    if (!app) throw new ServerError("app.not-found", `No app has the ID ${appId}.`);
    if (!mayPublishTo(publisher, app.id)) throw notInScope();
    const [artifact] =
        app.currentArtifactId === null
            ? []
            : await db.select().from(artifacts).where(eq(artifacts.id, app.currentArtifactId));
    if (!artifact || !isCurrentAndAvailable(context, app, artifact)) {
        throw new ServerError("artifact.not-found", `${app.name} has no available current build.`);
    }
    return release(app, artifact);
}

/** The build of this artifact, which must be its app's current, available one. */
export async function artifactRelease(
    context: ServerContext,
    publisher: Publisher,
    artifactId: string,
): Promise<Release> {
    const [row] = await context.persistence.db
        .select({ app: apps, artifact: artifacts })
        .from(artifacts)
        .innerJoin(apps, eq(apps.id, artifacts.appId))
        .where(eq(artifacts.id, artifactId));
    if (!row) throw new ServerError("artifact.not-found", `No build has the ID ${artifactId}.`);
    if (!mayPublishTo(publisher, row.app.id)) throw notInScope();
    if (!isCurrentAndAvailable(context, row.app, row.artifact)) {
        throw new ServerError(
            "artifact.not-current",
            `This build is not ${row.app.name}'s current, available build.`,
        );
    }
    return release(row.app, row.artifact);
}
