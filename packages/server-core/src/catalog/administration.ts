import { and, eq, isNull, sql } from "drizzle-orm";

import { auditStatement } from "../audit";
import type { ActiveMember, ServerContext } from "../context";
import { apps, artifacts } from "../db/catalog";
import { ServerError } from "../errors";
import { memberActor, requireAdministrator } from "../membership/authorization";
import { commit, guard } from "../persistence/atomic";
import { type App, getApp, getArtifact } from "./apps";
import { type Artifact, artifactState } from "./artifacts";

/**
 * Stops offering a build. Its version/build stays reserved, grants for it stop working at their
 * next request, and if it was current the app has no current build until one is selected.
 */
export async function withdrawArtifact(
    context: ServerContext,
    actor: ActiveMember,
    artifactId: string,
): Promise<Artifact> {
    requireAdministrator(actor);
    const { db } = context.persistence;
    const [artifact] = await db.select().from(artifacts).where(eq(artifacts.id, artifactId));
    if (!artifact) throw new ServerError("artifact.not-found", "No build has this ID.");
    if (!artifact.withdrawnAt) {
        const now = context.clock.now();
        await context.persistence.atomic([
            db
                .update(artifacts)
                .set({ withdrawnAt: now })
                .where(and(eq(artifacts.id, artifactId), isNull(artifacts.withdrawnAt))),
            db
                .update(apps)
                .set({ currentArtifactId: null, updatedAt: now })
                .where(and(eq(apps.id, artifact.appId), eq(apps.currentArtifactId, artifactId))),
            auditStatement(context, {
                action: "artifact.withdrawn",
                actor: memberActor(actor),
                subject: artifactId,
            }),
        ]);
    }
    return getArtifact(context, actor, artifactId);
}

/** Selects an app's current build, compare-and-set on the current build the caller saw. */
export async function setCurrentArtifact(
    context: ServerContext,
    actor: ActiveMember,
    appId: string,
    selection: { readonly artifactId: string; readonly expectedCurrentArtifactId: string | null },
): Promise<App> {
    requireAdministrator(actor);
    const { db } = context.persistence;
    const [app] = await db.select().from(apps).where(eq(apps.id, appId));
    if (!app) throw new ServerError("app.not-found", "No app has this ID.");
    const [artifact] = await db
        .select()
        .from(artifacts)
        .where(eq(artifacts.id, selection.artifactId));
    if (!artifact) throw new ServerError("artifact.not-found", "No build has this ID.");
    if (artifact.appId !== appId)
        throw new ServerError("artifact.wrong-app", "The build belongs to another app.");
    const state = artifactState(artifact, context.clock.now());
    if (state === "withdrawn")
        throw new ServerError("artifact.withdrawn", "A withdrawn build cannot be current.");
    if (state === "expired")
        throw new ServerError(
            "artifact.expired",
            "A build with an expired profile cannot be current.",
        );
    const committed = await commit(context.persistence, [
        guard(
            db,
            sql`exists (select 1 from ${apps} where ${apps.id} = ${appId} and ${apps.currentArtifactId} is ${selection.expectedCurrentArtifactId})`,
        ),
        db
            .update(apps)
            .set({ currentArtifactId: selection.artifactId, updatedAt: context.clock.now() })
            .where(eq(apps.id, appId)),
        auditStatement(context, {
            action: "app.current-selected",
            actor: memberActor(actor),
            subject: appId,
            details: { artifactId: selection.artifactId, previous: app.currentArtifactId },
        }),
    ]);
    if (!committed) {
        const [now] = await db
            .select({ currentArtifactId: apps.currentArtifactId })
            .from(apps)
            .where(eq(apps.id, appId));
        throw new ServerError(
            "app.current-changed",
            "The app's current build changed since you looked.",
            {
                facts: { currentArtifactId: now?.currentArtifactId ?? null },
            },
        );
    }
    return getApp(context, actor, appId);
}
