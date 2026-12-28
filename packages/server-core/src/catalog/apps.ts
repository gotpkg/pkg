import { and, asc, desc, eq, gt, inArray, lt, or } from "drizzle-orm";

import { groupsOfApps, type GroupReference } from "../access/memberships";
import { memberAppAccess } from "../access/rule";
import type { ActiveMember, ServerContext } from "../context";
import { apps, artifacts } from "../db/catalog";
import { installationRequests, launchReports } from "../db/delivery";
import { ServerError } from "../errors";
import { cursorKey, type Page, type PageRequest, pageLimit, pageOf } from "../pagination";
import { compareKeys } from "../versions/version";
import { type Artifact, artifactState, type ArtifactRow, presentArtifact } from "./artifacts";

type AppRow = typeof apps.$inferSelect;

/** What the server knows about the viewing member and an app. */
export interface CallerAppState {
    /** The newest installation request; not evidence of installation. */
    readonly lastRequest: { readonly artifactId: string; readonly requestedAt: Date } | null;
    /** The most recently seen launch report (apps with the in-app updates SDK only). */
    readonly lastReport: {
        readonly version: string;
        readonly build: string;
        readonly lastSeenAt: Date;
    } | null;
    /** Whether a launch report shows a build older than the current, available one. */
    readonly updateAvailable: boolean;
}

/**
 * An app in the catalog. Installing its current build replaces a copy with the same bundle
 * identifier and signing team and keeps its data; the catalog does not claim it is newer than
 * the member's copy unless a launch report says so.
 */
export interface App {
    readonly id: string;
    readonly teamId: string;
    readonly bundleId: string;
    readonly name: string;
    readonly description: string | null;
    /** Changes whenever the artwork does; null without artwork. */
    readonly artworkVersion: string | null;
    readonly current: Artifact | null;
    /** The newest version/build ever published, withdrawn ones included. */
    readonly newestRelease: { readonly version: string; readonly build: string } | null;
    /** The groups that may download it, All members first: administrators only, else null. */
    readonly groups: GroupReference[] | null;
    readonly caller: CallerAppState;
    readonly updatedAt: Date;
    /** The current build's presence scheme; null without a current build, or one that lacks it. */
    readonly presenceScheme: string | null;
    /** Whether the app has builds, and every one of them, withdrawn and expired too, was inspected and has the scheme. */
    readonly allReleasesHavePresenceScheme: boolean;
}

/** The apps the viewer may access, by name; the filter applies before paging. */
export async function listApps(
    context: ServerContext,
    viewer: ActiveMember,
    page: PageRequest,
): Promise<Page<App>> {
    const limit = pageLimit(page);
    const after = cursorKey(page, 2);
    const rows = await context.persistence.db
        .select()
        .from(apps)
        .where(
            and(
                memberAppAccess(viewer.memberId, apps.id),
                after
                    ? or(
                          gt(apps.name, String(after[0])),
                          and(eq(apps.name, String(after[0])), gt(apps.id, String(after[1]))),
                      )
                    : undefined,
            ),
        )
        .orderBy(asc(apps.name), asc(apps.id))
        .limit(limit + 1);
    const presented = await presentApps(context, viewer, rows.slice(0, limit));
    return pageOf(
        rows,
        limit,
        row => [row.name, row.id],
        row => presented.get(row.id) as App,
    );
}

export async function getApp(
    context: ServerContext,
    viewer: ActiveMember,
    appId: string,
): Promise<App> {
    const row = await accessibleApp(context, viewer, appId);
    return (await presentApps(context, viewer, [row])).get(appId) as App;
}

async function presentApps(
    context: ServerContext,
    viewer: ActiveMember,
    rows: readonly AppRow[],
): Promise<Map<string, App>> {
    const { db } = context.persistence;
    const now = context.clock.now();
    const appIds = rows.map(row => row.id);
    const releases = appIds.length
        ? await db.select().from(artifacts).where(inArray(artifacts.appId, appIds))
        : [];
    // Filtered by member alone: D1 binds at most 100 parameters, and a page may hold 100 apps.
    const requests = await db
        .select()
        .from(installationRequests)
        .where(eq(installationRequests.memberId, viewer.memberId))
        .orderBy(desc(installationRequests.requestedAt));
    const reports = await db
        .select()
        .from(launchReports)
        .where(eq(launchReports.memberId, viewer.memberId))
        .orderBy(desc(launchReports.lastSeenAt));
    const groups = viewer.role === "administrator" ? await groupsOfApps(db, appIds) : null;
    const presented = new Map<string, App>();
    for (const row of rows) {
        const appReleases = releases.filter(release => release.appId === row.id);
        const current = appReleases.find(release => release.id === row.currentArtifactId) ?? null;
        const appReports = reports.filter(
            report => report.teamId === row.teamId && report.bundleId === row.bundleId,
        );
        const request = requests.find(candidate => candidate.appId === row.id);
        const newest = appReleases.reduce<ArtifactRow | null>(
            (best, release) =>
                best === null || compareRelease(release, best) > 0 ? release : best,
            null,
        );
        const lastReport = appReports[0];
        presented.set(row.id, {
            id: row.id,
            teamId: row.teamId,
            bundleId: row.bundleId,
            name: row.name,
            description: row.description,
            artworkVersion:
                row.artworkKey
                    ?.split("/")
                    .at(-1)
                    ?.replace(/\.png$/, "") ?? null,
            current: current
                ? presentArtifact(current, {
                      currentArtifactId: row.currentArtifactId,
                      viewer,
                      now,
                  })
                : null,
            newestRelease: newest ? { version: newest.version, build: newest.build } : null,
            groups: groups?.get(row.id) ?? null,
            caller: {
                lastRequest: request
                    ? { artifactId: request.artifactId, requestedAt: request.requestedAt }
                    : null,
                lastReport: lastReport
                    ? {
                          version: lastReport.version,
                          build: lastReport.build,
                          lastSeenAt: lastReport.lastSeenAt,
                      }
                    : null,
                updateAvailable:
                    current !== null &&
                    artifactState(current, now) === "available" &&
                    appReports.some(report => compareRelease(current, report) > 0),
            },
            updatedAt: row.updatedAt,
            presenceScheme: current?.presenceScheme ?? null,
            allReleasesHavePresenceScheme:
                appReleases.length > 0 &&
                appReleases.every(
                    release =>
                        release.presenceSchemeInspectedAt !== null &&
                        release.presenceScheme !== null,
                ),
        });
    }
    return presented;
}

export function compareRelease(
    a: { readonly versionKey: string; readonly buildKey: string },
    b: { readonly versionKey: string; readonly buildKey: string },
): number {
    return compareKeys(a.versionKey, b.versionKey) || compareKeys(a.buildKey, b.buildKey);
}

/** Retained builds, newest first. Keeping a build does not promise it can replace a newer one's data. */
export async function listReleases(
    context: ServerContext,
    viewer: ActiveMember,
    appId: string,
    page: PageRequest,
): Promise<Page<Artifact>> {
    const { db } = context.persistence;
    const app = await accessibleApp(context, viewer, appId);
    const limit = pageLimit(page);
    const after = cursorKey(page, 3);
    const before = after
        ? or(
              lt(artifacts.versionKey, String(after[0])),
              and(
                  eq(artifacts.versionKey, String(after[0])),
                  lt(artifacts.buildKey, String(after[1])),
              ),
              and(
                  eq(artifacts.versionKey, String(after[0])),
                  eq(artifacts.buildKey, String(after[1])),
                  lt(artifacts.id, String(after[2])),
              ),
          )
        : undefined;
    const rows = await db
        .select()
        .from(artifacts)
        .where(and(eq(artifacts.appId, appId), before))
        .orderBy(desc(artifacts.versionKey), desc(artifacts.buildKey), desc(artifacts.id))
        .limit(limit + 1);
    const now = context.clock.now();
    return pageOf(
        rows,
        limit,
        row => [row.versionKey, row.buildKey, row.id],
        row => presentArtifact(row, { currentArtifactId: app.currentArtifactId, viewer, now }),
    );
}

export async function getArtifact(
    context: ServerContext,
    viewer: ActiveMember,
    artifactId: string,
): Promise<Artifact> {
    const [row] = await context.persistence.db
        .select({ artifact: artifacts, currentArtifactId: apps.currentArtifactId })
        .from(artifacts)
        .innerJoin(apps, eq(apps.id, artifacts.appId))
        .where(and(eq(artifacts.id, artifactId), memberAppAccess(viewer.memberId, apps.id)));
    if (!row) throw new ServerError("artifact.not-found", "No build has this ID.");
    return presentArtifact(row.artifact, {
        currentArtifactId: row.currentArtifactId,
        viewer,
        now: context.clock.now(),
    });
}

export async function readAppArtwork(
    context: ServerContext,
    viewer: ActiveMember,
    appId: string,
): Promise<{ contentType: "image/png"; body: ReadableStream<Uint8Array> }> {
    const app = await accessibleApp(context, viewer, appId);
    const body = app.artworkKey ? await context.storage.get(app.artworkKey) : null;
    if (!body) throw new ServerError("image.not-found", "This app has no artwork.");
    return { contentType: "image/png", body };
}

/** The app, or `app.not-found` when it does not exist or the viewer may not access it. */
async function accessibleApp(
    context: ServerContext,
    viewer: ActiveMember,
    appId: string,
): Promise<AppRow> {
    const [row] = await context.persistence.db
        .select()
        .from(apps)
        .where(and(eq(apps.id, appId), memberAppAccess(viewer.memberId, apps.id)));
    if (!row) throw new ServerError("app.not-found", "No app has this ID.");
    return row;
}
