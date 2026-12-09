import type { ServerContext } from "@gotpkg/server-core";

import {
    deleteClient,
    deletePushSubscription,
    issueUpdateCredential,
    listNotificationFailures,
    putPushSubscription,
    revokeFoundUpdateCredential,
    revokeUpdateCredentials,
} from "@gotpkg/server-core";

import type { ApiEnv } from "../env";
import type { RouteHandlers } from "../generated/hono.gen";

import { memberOf, pageOf } from "../caller";

type ClientOperations =
    | "deleteClient"
    | "issueUpdateCredential"
    | "revokeUpdateCredential"
    | "revokeFoundUpdateCredential"
    | "putPushSubscription"
    | "deletePushSubscription"
    | "listNotificationFailures";

/** The operations of a pkg installation, with an access token issued to pkg-ios. */
export function clientHandlers(
    context: ServerContext,
): Pick<RouteHandlers<ApiEnv>, ClientOperations> {
    return {
        async deleteClient(c) {
            await deleteClient(
                context,
                memberOf(c).memberId,
                c.req.valid("param").clientInstallationId,
            );
            return c.body(null, 204);
        },

        async issueUpdateCredential(c) {
            const { clientInstallationId } = c.req.valid("param");
            const issued = await issueUpdateCredential(
                context,
                memberOf(c).memberId,
                clientInstallationId,
            );
            return c.json({ ...issued, expiresAt: issued.expiresAt.toISOString() }, 200);
        },

        async revokeUpdateCredential(c) {
            await revokeUpdateCredentials(
                context,
                memberOf(c).memberId,
                c.req.valid("param").clientInstallationId,
            );
            return c.body(null, 204);
        },

        async revokeFoundUpdateCredential(c) {
            memberOf(c);
            await revokeFoundUpdateCredential(context, c.req.valid("json").credential);
            return c.body(null, 204);
        },

        async putPushSubscription(c) {
            const { clientInstallationId } = c.req.valid("param");
            const subscription = await putPushSubscription(
                context,
                memberOf(c).memberId,
                clientInstallationId,
                c.req.valid("json"),
            );
            return c.json(
                {
                    ...subscription,
                    createdAt: subscription.createdAt.toISOString(),
                    updatedAt: subscription.updatedAt.toISOString(),
                },
                200,
            );
        },

        async deletePushSubscription(c) {
            await deletePushSubscription(
                context,
                memberOf(c).memberId,
                c.req.valid("param").clientInstallationId,
            );
            return c.body(null, 204);
        },

        async listNotificationFailures(c) {
            const page = await listNotificationFailures(
                context,
                memberOf(c),
                pageOf(c.req.valid("query")),
            );
            return c.json(
                {
                    items: page.items.map(failure => ({
                        ...failure,
                        updatedAt: failure.updatedAt.toISOString(),
                    })),
                    nextCursor: page.nextCursor,
                },
                200,
            );
        },
    };
}
