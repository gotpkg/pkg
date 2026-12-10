import type { ServerContext } from "@gotpkg/server-core";

import {
    addGroupMember,
    createGroup,
    deleteGroup,
    getGroup,
    listGroupMembers,
    listGroups,
    removeGroupMember,
    updateGroup,
} from "@gotpkg/server-core";

import type { ApiEnv } from "../env";
import type { RouteHandlers } from "../generated/hono.gen";

import { memberOf, pageOf } from "../caller";
import { presentMember } from "../present-members";

type GroupOperations =
    | "listGroups"
    | "createGroup"
    | "getGroup"
    | "updateGroup"
    | "deleteGroup"
    | "listGroupMembers"
    | "addGroupMember"
    | "removeGroupMember";

export function groupHandlers(
    context: ServerContext,
): Pick<RouteHandlers<ApiEnv>, GroupOperations> {
    const { origin } = context.config.public;
    return {
        async listGroups(c) {
            const page = await listGroups(context, memberOf(c), pageOf(c.req.valid("query")));
            return c.json(page, 200);
        },

        async createGroup(c) {
            const group = await createGroup(context, memberOf(c), c.req.valid("json"));
            return c.json(group, 201);
        },

        async getGroup(c) {
            const group = await getGroup(context, memberOf(c), c.req.valid("param").groupId);
            return c.json(group, 200);
        },

        async updateGroup(c) {
            const group = await updateGroup(
                context,
                memberOf(c),
                c.req.valid("param").groupId,
                c.req.valid("json"),
            );
            return c.json(group, 200);
        },

        async deleteGroup(c) {
            const receipt = await deleteGroup(context, memberOf(c), c.req.valid("param").groupId);
            return c.json(receipt, 200);
        },

        async listGroupMembers(c) {
            const page = await listGroupMembers(
                context,
                memberOf(c),
                c.req.valid("param").groupId,
                pageOf(c.req.valid("query")),
            );
            return c.json(
                {
                    items: page.items.map(entry => presentMember(origin, entry)),
                    nextCursor: page.nextCursor,
                },
                200,
            );
        },

        async addGroupMember(c) {
            const { groupId, email } = c.req.valid("param");
            const entry = await addGroupMember(context, memberOf(c), groupId, email);
            return c.json(presentMember(origin, entry), 200);
        },

        async removeGroupMember(c) {
            const { groupId, email } = c.req.valid("param");
            const entry = await removeGroupMember(context, memberOf(c), groupId, email);
            return c.json(presentMember(origin, entry), 200);
        },
    };
}
