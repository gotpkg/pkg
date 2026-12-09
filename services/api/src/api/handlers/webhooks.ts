import type { ServerContext } from "@gotpkg/server-core";

import {
    createWebhookEndpoint,
    deleteWebhookEndpoint,
    listWebhookEndpoints,
    listWebhookFailures,
    rotateWebhookSecret,
    testWebhookEndpoint,
    updateWebhookEndpoint,
} from "@gotpkg/server-core";

import type { ApiEnv } from "../env";
import type { RouteHandlers } from "../generated/hono.gen";

import { memberOf, pageOf } from "../caller";
import {
    presentIssuedWebhookEndpoint,
    presentWebhookEndpoint,
    presentWebhookFailure,
} from "../present-webhooks";

type Operations =
    | "listWebhookEndpoints"
    | "createWebhookEndpoint"
    | "updateWebhookEndpoint"
    | "deleteWebhookEndpoint"
    | "rotateWebhookSecret"
    | "testWebhookEndpoint"
    | "listWebhookFailures";

export function webhookHandlers(context: ServerContext): Pick<RouteHandlers<ApiEnv>, Operations> {
    return {
        async listWebhookEndpoints(c) {
            const page = await listWebhookEndpoints(
                context,
                memberOf(c),
                pageOf(c.req.valid("query")),
            );
            return c.json(
                { items: page.items.map(presentWebhookEndpoint), nextCursor: page.nextCursor },
                200,
            );
        },

        async createWebhookEndpoint(c) {
            const body = c.req.valid("json");
            const issued = await createWebhookEndpoint(context, memberOf(c), {
                url: body.url,
                events: body.events,
                description: body.description ?? null,
            });
            return c.json(presentIssuedWebhookEndpoint(issued), 201);
        },

        async updateWebhookEndpoint(c) {
            const endpoint = await updateWebhookEndpoint(
                context,
                memberOf(c),
                c.req.valid("param").webhookId,
                c.req.valid("json"),
            );
            return c.json(presentWebhookEndpoint(endpoint), 200);
        },

        async deleteWebhookEndpoint(c) {
            await deleteWebhookEndpoint(context, memberOf(c), c.req.valid("param").webhookId);
            return c.body(null, 204);
        },

        async rotateWebhookSecret(c) {
            const issued = await rotateWebhookSecret(
                context,
                memberOf(c),
                c.req.valid("param").webhookId,
            );
            return c.json(presentIssuedWebhookEndpoint(issued), 200);
        },

        async testWebhookEndpoint(c) {
            const result = await testWebhookEndpoint(
                context,
                memberOf(c),
                c.req.valid("param").webhookId,
            );
            return c.json(result, 200);
        },

        async listWebhookFailures(c) {
            const page = await listWebhookFailures(
                context,
                memberOf(c),
                pageOf(c.req.valid("query")),
            );
            return c.json(
                { items: page.items.map(presentWebhookFailure), nextCursor: page.nextCursor },
                200,
            );
        },
    };
}
