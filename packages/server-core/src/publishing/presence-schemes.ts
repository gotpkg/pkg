import { and, asc, eq, isNotNull } from "drizzle-orm";

import type { ServerContext } from "../context";
import { apps, artifacts } from "../db/catalog";
import { presenceSchemeOf } from "../ipa/presence-scheme";
import { mayPublishTo, notInScope, type Publisher, requirePublisher } from "./publisher";

/** The presence schemes a build of pkg declares. It names no app, ID, version or build. */
export interface PresenceSchemeList {
    /** Computed from the server's pkg bundle identifier, whether or not a build of pkg has it. */
    readonly pkgScheme: string;
    /** Every app's current-build scheme, in catalog order, each once at its first place. */
    readonly schemes: string[];
}

/**
 * What building pkg needs before there is a candidate build, for every app whatever the caller's
 * access: an administrator, or an automation credential that may publish the server's pkg app.
 */
export async function listPresenceSchemes(
    context: ServerContext,
    publisher: Publisher,
): Promise<PresenceSchemeList> {
    requirePublisher(publisher);
    const { db } = context.persistence;
    const { pkgApp } = context.config.public;
    if (publisher.kind === "automation" && publisher.credential.appIds !== null) {
        const [app] = await db
            .select({ id: apps.id })
            .from(apps)
            .where(and(eq(apps.teamId, pkgApp.teamId), eq(apps.bundleId, pkgApp.bundleId)));
        if (!mayPublishTo(publisher, app?.id ?? null)) throw notInScope();
    }
    const rows = await db
        .select({ scheme: artifacts.presenceScheme })
        .from(apps)
        .innerJoin(artifacts, eq(artifacts.id, apps.currentArtifactId))
        .where(isNotNull(artifacts.presenceScheme))
        .orderBy(asc(apps.name), asc(apps.id));
    const schemes = new Set(rows.map(row => row.scheme).filter(scheme => scheme !== null));
    return { pkgScheme: await presenceSchemeOf(pkgApp.bundleId), schemes: [...schemes] };
}
