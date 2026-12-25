import type { ServerContext } from "@gotpkg/server-core";

import {
    createAutomationCredential,
    createUpload,
    deleteUpload,
    getUpload,
    listAutomationCredentials,
    listPresenceSchemes,
    preflightPublication,
    publishUpload,
    revokeAutomationCredential,
} from "@gotpkg/server-core";

import type { ApiEnv } from "../env";
import type { RouteHandlers } from "../generated/hono.gen";

import { memberOf, pageOf, publisherOf } from "../caller";
import { presentPreflight } from "../present-catalog";
import { presentCredential, presentReceipt, presentUpload } from "../present-publishing";

type PublishingOperations =
    | "preflightPublication"
    | "listPresenceSchemes"
    | "createUpload"
    | "getUpload"
    | "deleteUpload"
    | "publishUpload"
    | "listAutomationCredentials"
    | "createAutomationCredential"
    | "revokeAutomationCredential";

export function publishingHandlers(
    context: ServerContext,
): Pick<RouteHandlers<ApiEnv>, PublishingOperations> {
    return {
        async preflightPublication(c) {
            const verdict = await preflightPublication(
                context,
                publisherOf(c),
                c.req.valid("json"),
            );
            return c.json(presentPreflight(verdict), 200);
        },

        async listPresenceSchemes(c) {
            return c.json(await listPresenceSchemes(context, publisherOf(c)), 200);
        },

        async createUpload(c) {
            const { upload, created } = await createUpload(
                context,
                publisherOf(c),
                c.req.valid("json"),
            );
            return created
                ? c.json(presentUpload(upload), 201)
                : c.json(presentUpload(upload), 200);
        },

        async getUpload(c) {
            const upload = await getUpload(context, publisherOf(c), c.req.valid("param").uploadId);
            return c.json(presentUpload(upload), 200);
        },

        async deleteUpload(c) {
            await deleteUpload(context, publisherOf(c), c.req.valid("param").uploadId);
            return c.body(null, 204);
        },

        async publishUpload(c) {
            const body = c.req.valid("json");
            const receipt = await publishUpload(
                context,
                publisherOf(c),
                c.req.valid("param").uploadId,
                {
                    notes: body.notes,
                    expectedCurrentArtifactId: body.expectedCurrentArtifactId,
                    allowCompatibilityChanges: body.allowCompatibilityChanges,
                    ...(body.description === undefined ? {} : { description: body.description }),
                    ...(body.groupIds === undefined ? {} : { groupIds: body.groupIds }),
                },
            );
            return c.json(presentReceipt(receipt), 200);
        },

        async listAutomationCredentials(c) {
            const page = await listAutomationCredentials(
                context,
                memberOf(c),
                pageOf(c.req.valid("query")),
            );
            return c.json(
                { items: page.items.map(presentCredential), nextCursor: page.nextCursor },
                200,
            );
        },

        async createAutomationCredential(c) {
            const body = c.req.valid("json");
            const issued = await createAutomationCredential(context, memberOf(c), {
                name: body.name,
                expiresInDays: body.expiresInDays,
                ...(body.appIds === undefined ? {} : { appIds: body.appIds }),
            });
            return c.json(
                { credential: presentCredential(issued.credential), secret: issued.secret },
                201,
            );
        },

        async revokeAutomationCredential(c) {
            await revokeAutomationCredential(
                context,
                memberOf(c),
                c.req.valid("param").credentialId,
            );
            return c.body(null, 204);
        },
    };
}
