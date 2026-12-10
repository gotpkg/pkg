import type { ServerContext } from "@gotpkg/server-core";

import {
    createProvisioningProfiles,
    getAppProvisioning,
    listPendingReprovisions,
} from "@gotpkg/server-core";

import type { ApiEnv } from "../env";
import type { RouteHandlers } from "../generated/hono.gen";

import { publisherOf } from "../caller";
import { presentAppProvisioning, presentProvisioningProfiles } from "../present-provisioning";

type Operations = "listPendingReprovisions" | "getAppProvisioning" | "createProvisioningProfiles";

export function provisioningHandlers(
    context: ServerContext,
): Pick<RouteHandlers<ApiEnv>, Operations> {
    return {
        async listPendingReprovisions(c) {
            const pending = await listPendingReprovisions(context, publisherOf(c));
            return c.json({ items: pending.map(presentAppProvisioning) }, 200);
        },

        async getAppProvisioning(c) {
            const provisioning = await getAppProvisioning(
                context,
                publisherOf(c),
                c.req.valid("param").appId,
            );
            return c.json(presentAppProvisioning(provisioning), 200);
        },

        async createProvisioningProfiles(c) {
            const generated = await createProvisioningProfiles(
                context,
                publisherOf(c),
                c.req.valid("param").artifactId,
                c.req.valid("json"),
            );
            return c.json(presentProvisioningProfiles(generated), 201);
        },
    };
}
