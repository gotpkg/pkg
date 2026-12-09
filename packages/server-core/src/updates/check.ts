import { and, eq, isNotNull } from "drizzle-orm";

import { memberAppAccess } from "../access/rule";
import { compareRelease } from "../catalog/apps";
import { artifactState, type ArtifactRow } from "../catalog/artifacts";
import type { ServerContext } from "../context";
import { apps, artifacts } from "../db/catalog";
import { grantStatements } from "../downloads/grants";
import { ServerError } from "../errors";
import { compareVersions, parseVersion, type Version } from "../versions/version";
import type { UpdateCaller } from "./credentials";

export interface RunningApp {
    readonly teamId: string;
    readonly bundleId: string;
    readonly version: string;
    readonly build: string;
}

export interface UpdateCheckRequest extends RunningApp {
    readonly osVersion: string;
}

export interface UpdateRelease {
    readonly artifactId: string;
    readonly version: string;
    readonly build: string;
    readonly minimumOS: string;
    readonly publishedAt: Date;
    readonly profileExpiresAt: Date;
    readonly notes: string;
}

/**
 * One outcome, never a URL. Release notes are bounded at publication, so the response stays
 * within the update protocol's 256 KiB.
 */
export interface UpdateCheck {
    readonly outcome: "up-to-date" | "available" | "unavailable" | "unknown-app";
    readonly runningBuildWithdrawn: boolean;
    readonly release: UpdateRelease | null;
    readonly reason: "expired" | "requires-newer-os" | null;
}

function parsed(text: string, field: string): Version {
    const version = parseVersion(text);
    if (!version)
        throw new ServerError(
            "update.invalid-request",
            `${field} must be 1 to 3 numbers separated by dots.`,
        );
    return version;
}

export function requireTeam(caller: UpdateCaller, teamId: string): void {
    if (teamId !== caller.teamId) {
        throw new ServerError(
            "update.team-mismatch",
            "The update credential covers only apps signed by pkg's team.",
        );
    }
}

/**
 * Whether the server has a newer installable build than the one running. An app the member may
 * not access is unknown, as one the server does not have.
 */
export async function checkForUpdate(
    context: ServerContext,
    caller: UpdateCaller,
    request: UpdateCheckRequest,
): Promise<UpdateCheck> {
    requireTeam(caller, request.teamId);
    const running = {
        versionKey: parsed(request.version, "version").key,
        buildKey: parsed(request.build, "build").key,
    };
    const osVersion = parsed(request.osVersion, "osVersion");
    const { db } = context.persistence;
    const [app] = await db
        .select()
        .from(apps)
        .where(
            and(
                eq(apps.teamId, request.teamId),
                eq(apps.bundleId, request.bundleId),
                memberAppAccess(caller.memberId, apps.id),
            ),
        );
    if (!app)
        return {
            outcome: "unknown-app",
            runningBuildWithdrawn: false,
            release: null,
            reason: null,
        };
    const [withdrawn] = await db
        .select({ id: artifacts.id })
        .from(artifacts)
        .where(
            and(
                eq(artifacts.appId, app.id),
                eq(artifacts.versionKey, running.versionKey),
                eq(artifacts.buildKey, running.buildKey),
                isNotNull(artifacts.withdrawnAt),
            ),
        );
    const runningBuildWithdrawn = withdrawn !== undefined;
    const [current] = app.currentArtifactId
        ? await db.select().from(artifacts).where(eq(artifacts.id, app.currentArtifactId))
        : [];
    if (!current || compareRelease(current, running) <= 0) {
        return { outcome: "up-to-date", runningBuildWithdrawn, release: null, reason: null };
    }
    const release = presentRelease(current);
    const minimumOS = parseVersion(current.minimumOS);
    if (artifactState(current, context.clock.now()) !== "available") {
        return { outcome: "unavailable", runningBuildWithdrawn, release, reason: "expired" };
    }
    if (minimumOS && compareVersions(minimumOS, osVersion) > 0) {
        return {
            outcome: "unavailable",
            runningBuildWithdrawn,
            release,
            reason: "requires-newer-os",
        };
    }
    return { outcome: "available", runningBuildWithdrawn, release, reason: null };
}

function presentRelease(row: ArtifactRow): UpdateRelease {
    return {
        artifactId: row.id,
        version: row.version,
        build: row.build,
        minimumOS: row.minimumOS,
        publishedAt: row.publishedAt,
        profileExpiresAt: row.profileExpiresAt,
        notes: row.notes,
    };
}

/**
 * A grant for exactly the app's current, available build, requested at installation time. Any
 * other artifact, or an app the member may not access, is a stale offer the SDK should refresh.
 */
export async function createUpdateGrant(
    context: ServerContext,
    caller: UpdateCaller,
    request: { readonly teamId: string; readonly bundleId: string; readonly artifactId: string },
): Promise<{ itmsServicesUrl: string; expiresAt: Date }> {
    requireTeam(caller, request.teamId);
    const { db } = context.persistence;
    const [row] = await db
        .select({ artifact: artifacts, currentArtifactId: apps.currentArtifactId })
        .from(apps)
        .innerJoin(artifacts, eq(artifacts.id, request.artifactId))
        .where(
            and(
                eq(apps.teamId, request.teamId),
                eq(apps.bundleId, request.bundleId),
                memberAppAccess(caller.memberId, apps.id),
            ),
        );
    const eligible =
        row &&
        row.currentArtifactId === request.artifactId &&
        artifactState(row.artifact, context.clock.now()) === "available";
    if (!eligible)
        throw new ServerError(
            "update.offer-stale",
            "This build is no longer the app's current installable build.",
        );
    const issued = await grantStatements(context, {
        artifact: row.artifact,
        memberId: caller.memberId,
        source: "update",
    });
    await context.persistence.atomic(issued.statements);
    return { itmsServicesUrl: issued.grant.itmsServicesUrl, expiresAt: issued.grant.expiresAt };
}
