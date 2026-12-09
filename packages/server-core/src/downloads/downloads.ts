import { and, eq, sql } from "drizzle-orm";

import { memberAppAccess } from "../access/rule";
import type { ServerContext } from "../context";
import { apps, artifacts } from "../db/catalog";
import { grants } from "../db/delivery";
import { allowList } from "../db/membership";
import { ServerError } from "../errors";
import { hashSecret } from "../tokens";
import { downloadUrls, refuseUnavailable } from "./grants";
import { installationManifest } from "./manifest";
import { parseRange } from "./range";

export interface DownloadRequest {
    /** The capability from the path. */
    readonly token: string;
    readonly file: "manifest" | "ipa";
    readonly method: "GET" | "HEAD";
    readonly range: string | null;
    readonly ifNoneMatch: string | null;
    readonly ifRange: string | null;
}

const privateHeaders = {
    "Cache-Control": "private, no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
};

/**
 * Answers a `/dl/<token>/…` request. The capability is checked on every request, HEAD and
 * conditional ones included: the grant must be unexpired, its member active and still allowed to
 * access the app, and the artifact neither withdrawn nor expired. Bytes stream from storage;
 * nothing is buffered.
 */
export async function serveDownload(
    context: ServerContext,
    request: DownloadRequest,
): Promise<Response> {
    const { artifact, app } = await authorizeDownload(context, request.token);
    if (request.file === "manifest") {
        const { ipaUrl } = downloadUrls(context.config.public.origin, request.token);
        const body = installationManifest({
            ipaUrl,
            bundleId: app.bundleId,
            version: artifact.version,
            title: artifact.name,
        });
        const bytes = new TextEncoder().encode(body);
        const headers = {
            ...privateHeaders,
            "Content-Type": "application/xml; charset=utf-8",
            "Content-Length": String(bytes.length),
        };
        return new Response(request.method === "HEAD" ? null : bytes, { status: 200, headers });
    }
    const etag = `"${artifact.sha256}"`;
    const common = { ...privateHeaders, ETag: etag, "Accept-Ranges": "bytes" };
    if (request.ifNoneMatch !== null && matchesEtag(request.ifNoneMatch, etag)) {
        return new Response(null, { status: 304, headers: common });
    }
    const honorsRange = request.ifRange === null || request.ifRange.trim() === etag;
    const selection = parseRange(honorsRange ? request.range : null, artifact.size);
    const range =
        selection.kind === "partial"
            ? { offset: selection.start, length: selection.end - selection.start + 1 }
            : null;
    const headers: Record<string, string> = {
        ...common,
        "Content-Type": "application/octet-stream",
        "Content-Length": String(range ? range.length : artifact.size),
        ...(selection.kind === "partial"
            ? { "Content-Range": `bytes ${selection.start}-${selection.end}/${artifact.size}` }
            : {}),
    };
    const status = range ? 206 : 200;
    if (request.method === "HEAD") return new Response(null, { status, headers });
    const body = await context.storage.get(artifact.storageKey, range ?? undefined);
    if (!body) throw new Error(`The artifact ${artifact.id} is missing from storage.`);
    return new Response(body, { status, headers });
}

async function authorizeDownload(context: ServerContext, token: string) {
    const now = context.clock.now();
    const [row] = await context.persistence.db
        .select({
            grant: grants,
            artifact: artifacts,
            app: apps,
            memberState: allowList.state,
            allowed:
                sql<number>`case when ${memberAppAccess(grants.memberId, apps.id)} then 1 else 0 end`.mapWith(
                    Number,
                ),
        })
        .from(grants)
        .innerJoin(artifacts, eq(artifacts.id, grants.artifactId))
        .innerJoin(apps, eq(apps.id, artifacts.appId))
        .leftJoin(allowList, and(eq(allowList.memberId, grants.memberId)))
        .where(eq(grants.tokenHash, await hashSecret(context.sha256, token)));
    if (!row) throw new ServerError("download.not-found", "This download link is not valid.");
    if (row.grant.expiresAt <= now)
        throw new ServerError(
            "download.expired",
            "This download link has expired. Request the installation again.",
        );
    if (row.memberState !== "active" || row.allowed !== 1)
        throw new ServerError("download.revoked", "This download link was revoked.");
    refuseUnavailable(row.artifact, now);
    return row;
}

function matchesEtag(header: string, etag: string): boolean {
    return header.split(",").some(candidate => {
        const value = candidate.trim().replace(/^W\//, "");
        return value === "*" || value === etag;
    });
}
