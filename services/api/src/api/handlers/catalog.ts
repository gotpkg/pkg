import type { ServerContext } from "@gotpkg/server-core";

import {
    createInstallationGrant,
    deleteMyInstallation,
    getApp,
    getArtifact,
    listAppInstallations,
    listApps,
    listMyInstallations,
    listReleases,
    readAppArtwork,
    setAppGroups,
    setCurrentArtifact,
    withdrawArtifact,
} from "@gotpkg/server-core";

import type { ApiEnv } from "../env";
import type { RouteHandlers } from "../generated/hono.gen";

import { memberOf, pageOf } from "../caller";
import { uncheckedResponse } from "../generated/hono.gen";
import { presentApp, presentArtifact } from "../present-catalog";
import { presentAppInstallation, presentInstallation } from "../present-installations";
import { problemBody } from "../problem";

type CatalogOperations =
    | "listApps"
    | "getApp"
    | "getAppArtwork"
    | "listReleases"
    | "setCurrentArtifact"
    | "setAppGroups"
    | "listAppInstallations"
    | "getArtifact"
    | "createInstallationGrant"
    | "withdrawArtifact"
    | "listMyInstallations"
    | "deleteMyInstallation";

export function catalogHandlers(
    context: ServerContext,
): Pick<RouteHandlers<ApiEnv>, CatalogOperations> {
    const { origin } = context.config.public;
    return {
        async listApps(c) {
            const page = await listApps(context, memberOf(c), pageOf(c.req.valid("query")));
            return c.json(
                {
                    items: page.items.map(app => presentApp(origin, app)),
                    nextCursor: page.nextCursor,
                },
                200,
            );
        },

        async getApp(c) {
            const app = await getApp(context, memberOf(c), c.req.valid("param").appId);
            return c.json(presentApp(origin, app), 200);
        },

        async getAppArtwork(c) {
            const artwork = await readAppArtwork(context, memberOf(c), c.req.valid("param").appId);
            // A stream from private storage: the typed helpers cannot carry one.
            return uncheckedResponse(
                new Response(artwork.body, {
                    headers: {
                        "Content-Type": artwork.contentType,
                        "Cache-Control": "private, max-age=300",
                    },
                }),
            );
        },

        async listReleases(c) {
            const { appId } = c.req.valid("param");
            const page = await listReleases(
                context,
                memberOf(c),
                appId,
                pageOf(c.req.valid("query")),
            );
            return c.json(
                { items: page.items.map(presentArtifact), nextCursor: page.nextCursor },
                200,
            );
        },

        async setCurrentArtifact(c) {
            const app = await setCurrentArtifact(
                context,
                memberOf(c),
                c.req.valid("param").appId,
                c.req.valid("json"),
            );
            return c.json(presentApp(origin, app), 200);
        },

        async setAppGroups(c) {
            const app = await setAppGroups(
                context,
                memberOf(c),
                c.req.valid("param").appId,
                c.req.valid("json").groupIds,
            );
            return c.json(presentApp(origin, app), 200);
        },

        async listAppInstallations(c) {
            const { appId } = c.req.valid("param");
            const page = await listAppInstallations(
                context,
                memberOf(c),
                appId,
                pageOf(c.req.valid("query")),
            );
            return c.json(
                { items: page.items.map(presentAppInstallation), nextCursor: page.nextCursor },
                200,
            );
        },

        async getArtifact(c) {
            const artifact = await getArtifact(
                context,
                memberOf(c),
                c.req.valid("param").artifactId,
            );
            return c.json(presentArtifact(artifact), 200);
        },

        async createInstallationGrant(c) {
            const grant = await createInstallationGrant(
                context,
                memberOf(c),
                c.req.valid("param").artifactId,
            );
            return c.json({ ...grant, expiresAt: grant.expiresAt.toISOString() }, 201);
        },

        async withdrawArtifact(c) {
            const artifact = await withdrawArtifact(
                context,
                memberOf(c),
                c.req.valid("param").artifactId,
            );
            return c.json(presentArtifact(artifact), 200);
        },

        async listMyInstallations(c) {
            const page = await listMyInstallations(
                context,
                memberOf(c).memberId,
                pageOf(c.req.valid("query")),
            );
            return c.json(
                { items: page.items.map(presentInstallation), nextCursor: page.nextCursor },
                200,
            );
        },

        async deleteMyInstallation(c) {
            const deleted = await deleteMyInstallation(
                context,
                memberOf(c).memberId,
                c.req.valid("param").installationId,
            );
            return deleted
                ? c.body(null, 204)
                : c.json(
                      problemBody(
                          404,
                          "resource.not-found",
                          "Not Found",
                          "You have no installation with this ID.",
                      ),
                      404,
                  );
        },
    };
}
