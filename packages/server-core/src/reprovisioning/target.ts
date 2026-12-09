import { eq } from "drizzle-orm";

import type { ArtifactRow } from "../catalog/artifacts";
import type { ServerContext } from "../context";
import { apps, artifacts } from "../db/catalog";
import { ServerError } from "../errors";
import { mayPublishTo, notInScope, type Publisher } from "../publishing/publisher";

/** The artifact re-provisioning replaces the IPA of, with its app. */
export interface ReprovisionTarget {
    readonly app: typeof apps.$inferSelect;
    readonly artifact: ArtifactRow;
}

/** The artifact and its app, refused when unknown or outside the publisher's apps. */
export async function readTarget(
    context: ServerContext,
    publisher: Publisher,
    artifactId: string,
): Promise<ReprovisionTarget> {
    const [row] = await context.persistence.db
        .select({ artifact: artifacts, app: apps })
        .from(artifacts)
        .innerJoin(apps, eq(apps.id, artifacts.appId))
        .where(eq(artifacts.id, artifactId));
    if (!row) throw new ServerError("artifact.not-found", "No build has this ID.");
    if (!mayPublishTo(publisher, row.app.id)) throw notInScope();
    return row;
}

/** Only the app's current, non-withdrawn build can have its IPA replaced. */
export function refuseNotCurrent({ app, artifact }: ReprovisionTarget): void {
    if (app.currentArtifactId !== artifact.id || artifact.withdrawnAt !== null) throw notCurrent();
}

export function notCurrent(): ServerError {
    return new ServerError(
        "artifact.not-current",
        "The build is no longer the app's current build. Check the app, then re-sign its current build.",
    );
}
