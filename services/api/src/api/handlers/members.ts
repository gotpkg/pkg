import type { ServerContext } from "@gotpkg/server-core";

import {
    changeMember,
    listMembers,
    putMember,
    readProfileImage,
    removeMember,
    removeProfileImage,
    renameMember,
    setDeviceEnrollmentSkipped,
} from "@gotpkg/server-core";

import type { ApiEnv } from "../env";
import type { RouteHandlers } from "../generated/hono.gen";

import { memberOf, pageOf } from "../caller";
import { uncheckedResponse } from "../generated/hono.gen";
import { me, presentInvitationReceipt, presentMember } from "../present-members";

type MemberOperations =
    | "getMe"
    | "updateMe"
    | "deleteMyImage"
    | "getMemberImage"
    | "listMembers"
    | "putMember"
    | "updateMember"
    | "removeMember";

export function memberHandlers(
    context: ServerContext,
): Pick<RouteHandlers<ApiEnv>, MemberOperations> {
    const { origin } = context.config.public;
    return {
        async getMe(c) {
            return c.json(await me(context, memberOf(c).memberId), 200);
        },

        async updateMe(c) {
            const { memberId } = memberOf(c);
            const { name, deviceEnrollmentSkipped } = c.req.valid("json");
            if (name !== undefined) {
                await renameMember(context, memberId, name);
            }
            if (deviceEnrollmentSkipped !== undefined) {
                await setDeviceEnrollmentSkipped(context, memberId, deviceEnrollmentSkipped);
            }
            return c.json(await me(context, memberId), 200);
        },

        async deleteMyImage(c) {
            const { memberId } = memberOf(c);
            await removeProfileImage(context, memberId);
            return c.json(await me(context, memberId), 200);
        },

        async getMemberImage(c) {
            memberOf(c);
            const image = await readProfileImage(context, c.req.valid("param").memberId);
            // A stream from private storage: the typed helpers cannot carry one.
            return uncheckedResponse(
                new Response(image.body, {
                    headers: {
                        "Content-Type": image.contentType,
                        "Content-Length": String(image.size),
                        "Cache-Control": "private, max-age=300",
                    },
                }),
            );
        },

        async listMembers(c) {
            const page = await listMembers(context, memberOf(c), pageOf(c.req.valid("query")));
            return c.json(
                {
                    items: page.items.map(entry => presentMember(origin, entry)),
                    nextCursor: page.nextCursor,
                },
                200,
            );
        },

        async putMember(c) {
            const { email } = c.req.valid("param");
            const body = c.req.valid("json");
            const receipt = await putMember(context, memberOf(c), {
                email,
                delivery: body.delivery,
                ...(body.role === undefined ? {} : { role: body.role }),
                ...(body.groupIds === undefined ? {} : { groupIds: body.groupIds }),
            });
            return c.json(presentInvitationReceipt(origin, receipt), 200);
        },

        async updateMember(c) {
            const { email } = c.req.valid("param");
            const { role, groupIds } = c.req.valid("json");
            const entry = await changeMember(context, memberOf(c), email, {
                ...(role === undefined ? {} : { role }),
                ...(groupIds === undefined ? {} : { groupIds }),
            });
            return c.json(presentMember(origin, entry), 200);
        },

        async removeMember(c) {
            const receipt = await removeMember(context, memberOf(c), c.req.valid("param").email);
            return c.json(receipt, 200);
        },
    };
}
