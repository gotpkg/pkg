import type { ServerContext } from "@gotpkg/server-core";

import { checkForUpdate, createUpdateGrant, recordLaunchReport } from "@gotpkg/server-core";

import type { ApiEnv } from "../env";
import type { RouteHandlers } from "../generated/hono.gen";

import { updateCallerOf } from "../caller";

/** Update protocol version 1: only an update credential reaches these. */
export function updateHandlers(
    context: ServerContext,
): Pick<RouteHandlers<ApiEnv>, "checkForUpdate" | "createUpdateGrant" | "reportLaunch"> {
    return {
        async checkForUpdate(c) {
            const check = await checkForUpdate(context, updateCallerOf(c), c.req.valid("json"));
            const release =
                check.release === null
                    ? null
                    : {
                          ...check.release,
                          publishedAt: check.release.publishedAt.toISOString(),
                          profileExpiresAt: check.release.profileExpiresAt.toISOString(),
                      };
            return c.json({ ...check, release }, 200);
        },

        async createUpdateGrant(c) {
            const grant = await createUpdateGrant(context, updateCallerOf(c), c.req.valid("json"));
            return c.json(
                {
                    itmsServicesUrl: grant.itmsServicesUrl,
                    expiresAt: grant.expiresAt.toISOString(),
                },
                201,
            );
        },

        async reportLaunch(c) {
            await recordLaunchReport(context, updateCallerOf(c), c.req.valid("json"));
            return c.body(null, 204);
        },
    };
}
