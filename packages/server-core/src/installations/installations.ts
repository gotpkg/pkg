import { and, asc, eq, gt, lte, sql } from "drizzle-orm";

import { memberAppAccess } from "../access/rule";
import { compareRelease } from "../catalog/apps";
import { artifactState } from "../catalog/artifacts";
import type { ActiveMember, ServerContext } from "../context";
import { user } from "../db/auth-schema";
import { apps, artifacts } from "../db/catalog";
import { launchReports } from "../db/delivery";
import { allowList } from "../db/membership";
import { ServerError } from "../errors";
import { requireAdministrator } from "../membership/authorization";
import { cursorKey, type Page, type PageRequest, pageLimit, pageOf } from "../pagination";
import { requireTeam, type UpdateCheckRequest } from "../updates/check";
import type { UpdateCaller } from "../updates/credentials";
import { parseVersion } from "../versions/version";

/** One installation's latest launch report: evidence that a build ran, not that data survived. */
export interface Installation {
    readonly id: string;
    readonly appId: string | null;
    readonly appName: string | null;
    readonly teamId: string;
    readonly bundleId: string;
    readonly version: string;
    readonly build: string;
    readonly osVersion: string;
    readonly firstSeenAt: Date;
    readonly lastSeenAt: Date;
    readonly updateAvailable: boolean;
}

/** A member's most recently seen installation of an app. */
export interface AppInstallation {
    readonly member: { readonly memberId: string; readonly name: string; readonly email: string };
    readonly installationId: string;
    readonly version: string;
    readonly build: string;
    readonly osVersion: string;
    readonly firstSeenAt: Date;
    readonly lastSeenAt: Date;
}

export interface LaunchReport extends UpdateCheckRequest {
    /** Random, created in the app's own container; new after reinstallation. */
    readonly installationId: string;
}

/** Keeps the latest report per member and installation, with first and last seen times. */
export async function recordLaunchReport(
    context: ServerContext,
    caller: UpdateCaller,
    report: LaunchReport,
): Promise<void> {
    requireTeam(caller, report.teamId);
    const version = parseVersion(report.version);
    const build = parseVersion(report.build);
    const valid =
        version &&
        build &&
        parseVersion(report.osVersion) &&
        /^[A-Za-z0-9._-]{1,128}$/.test(report.installationId);
    if (!valid) throw new ServerError("update.invalid-request", "The launch report is not valid.");
    const now = context.clock.now();
    const latest = {
        teamId: report.teamId,
        bundleId: report.bundleId,
        version: report.version,
        versionKey: version.key,
        build: report.build,
        buildKey: build.key,
        osVersion: report.osVersion,
        lastSeenAt: now,
    };
    await context.persistence.db
        .insert(launchReports)
        .values({
            memberId: caller.memberId,
            installationId: report.installationId,
            firstSeenAt: now,
            ...latest,
        })
        .onConflictDoUpdate({
            target: [launchReports.memberId, launchReports.installationId],
            set: latest,
        });
}

/**
 * The member's own launch reports. One from an app the member may not access shows no app and no
 * update, as one from an app the server does not have.
 */
export async function listMyInstallations(
    context: ServerContext,
    memberId: string,
    page: PageRequest,
): Promise<Page<Installation>> {
    const limit = pageLimit(page);
    const after = cursorKey(page, 1);
    const { db } = context.persistence;
    const rows = await db
        .select({ report: launchReports, app: apps, current: artifacts })
        .from(launchReports)
        .leftJoin(
            apps,
            and(
                eq(apps.teamId, launchReports.teamId),
                eq(apps.bundleId, launchReports.bundleId),
                memberAppAccess(memberId, apps.id),
            ),
        )
        .leftJoin(artifacts, eq(artifacts.id, apps.currentArtifactId))
        .where(
            and(
                eq(launchReports.memberId, memberId),
                after ? gt(launchReports.installationId, String(after[0])) : undefined,
            ),
        )
        .orderBy(asc(launchReports.installationId))
        .limit(limit + 1);
    const now = context.clock.now();
    return pageOf(
        rows,
        limit,
        row => [row.report.installationId],
        ({ report, app, current }) => ({
            id: report.installationId,
            appId: app?.id ?? null,
            appName: app?.name ?? null,
            teamId: report.teamId,
            bundleId: report.bundleId,
            version: report.version,
            build: report.build,
            osVersion: report.osVersion,
            firstSeenAt: report.firstSeenAt,
            lastSeenAt: report.lastSeenAt,
            updateAvailable:
                current !== null &&
                artifactState(current, now) === "available" &&
                compareRelease(current, report) > 0,
        }),
    );
}

/** Deletes one of the member's own installation records; false when there was none. */
export async function deleteMyInstallation(
    context: ServerContext,
    memberId: string,
    installationId: string,
): Promise<boolean> {
    const deleted = await context.persistence.db
        .delete(launchReports)
        .where(
            and(
                eq(launchReports.memberId, memberId),
                eq(launchReports.installationId, installationId),
            ),
        )
        .returning({ installationId: launchReports.installationId });
    return deleted.length > 0;
}

/** Each member's latest reported build of an app, for administrators. */
export async function listAppInstallations(
    context: ServerContext,
    actor: ActiveMember,
    appId: string,
    page: PageRequest,
): Promise<Page<AppInstallation>> {
    requireAdministrator(actor);
    const { db } = context.persistence;
    const [app] = await db.select().from(apps).where(eq(apps.id, appId));
    if (!app) throw new ServerError("app.not-found", "No app has this ID.");
    const limit = pageLimit(page);
    const after = cursorKey(page, 1);
    const newest = sql`${launchReports.lastSeenAt} = (select max(latest.last_seen_at) from ${launchReports} as latest
        where latest.member_id = ${launchReports.memberId} and latest.team_id = ${app.teamId} and latest.bundle_id = ${app.bundleId})`;
    const rows = await db
        .select({ report: launchReports, name: user.name, email: allowList.email })
        .from(launchReports)
        .innerJoin(user, eq(user.id, launchReports.memberId))
        .innerJoin(allowList, eq(allowList.memberId, launchReports.memberId))
        .where(
            and(
                eq(launchReports.teamId, app.teamId),
                eq(launchReports.bundleId, app.bundleId),
                newest,
                after ? gt(launchReports.memberId, String(after[0])) : undefined,
            ),
        )
        .orderBy(asc(launchReports.memberId), asc(launchReports.installationId))
        .limit(limit + 1);
    const onePerMember = rows.filter(
        (row, index) => rows[index - 1]?.report.memberId !== row.report.memberId,
    );
    return pageOf(
        onePerMember,
        limit,
        row => [row.report.memberId],
        ({ report, name, email }) => ({
            member: { memberId: report.memberId, name, email },
            installationId: report.installationId,
            version: report.version,
            build: report.build,
            osVersion: report.osVersion,
            firstSeenAt: report.firstSeenAt,
            lastSeenAt: report.lastSeenAt,
        }),
    );
}

/** Deletes records unseen for the retention period (180 days by default). */
export async function pruneLaunchReports(context: ServerContext): Promise<number> {
    const cutoff = new Date(
        context.clock.now().getTime() - context.config.limits.launchReportRetentionMs,
    );
    const deleted = await context.persistence.db
        .delete(launchReports)
        .where(lte(launchReports.lastSeenAt, cutoff))
        .returning({ installationId: launchReports.installationId });
    return deleted.length;
}
