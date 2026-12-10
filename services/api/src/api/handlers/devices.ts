import type { ServerContext } from "@gotpkg/server-core";

import {
    createDeviceEnrollment,
    getDeviceEnrollmentProfile,
    listDevices,
    listMyDevices,
    recordDevice,
    removeMyDevice,
    retryDeviceRegistration,
    updateMyDevice,
} from "@gotpkg/server-core";

import type { ApiEnv } from "../env";
import type { RouteHandlers } from "../generated/hono.gen";

import { memberOf, pageOf } from "../caller";
import { presentDevice, presentEnrollment } from "../present-devices";

type Operations =
    | "listMyDevices"
    | "updateMyDevice"
    | "removeMyDevice"
    | "createDeviceEnrollment"
    | "getDeviceEnrollmentProfile"
    | "listDevices"
    | "recordDevice"
    | "retryDeviceRegistration";

export function deviceHandlers(context: ServerContext): Pick<RouteHandlers<ApiEnv>, Operations> {
    const { origin } = context.config.public;
    return {
        async listMyDevices(c) {
            const mine = await listMyDevices(context, memberOf(c));
            return c.json({ items: mine.items.map(presentDevice), limit: mine.limit }, 200);
        },

        async updateMyDevice(c) {
            const { deviceId } = c.req.valid("param");
            const { label } = c.req.valid("json");
            const device = await updateMyDevice(
                context,
                memberOf(c),
                deviceId,
                label === undefined ? {} : { label },
            );
            return c.json(presentDevice(device), 200);
        },

        async removeMyDevice(c) {
            await removeMyDevice(context, memberOf(c), c.req.valid("param").deviceId);
            return c.body(null, 204);
        },

        async createDeviceEnrollment(c) {
            const returnTo = c.req.valid("json")?.returnTo;
            const enrollment = await createDeviceEnrollment(
                context,
                memberOf(c),
                returnTo === undefined ? {} : { returnTo },
            );
            return c.json(presentEnrollment(origin, enrollment), 201);
        },

        async getDeviceEnrollmentProfile(c) {
            const { enrollmentId } = c.req.valid("param");
            const profile = await getDeviceEnrollmentProfile(context, memberOf(c), enrollmentId);
            return c.body(profile.bytes.slice(), 200, {
                "Content-Type": "application/x-apple-aspen-config",
                "Content-Disposition": `attachment; filename="${profile.filename}"`,
                "Cache-Control": "private, no-store",
            });
        },

        async listDevices(c) {
            const query = c.req.valid("query");
            const page = await listDevices(context, memberOf(c), {
                ...pageOf(query),
                pending: query.pending,
            });
            return c.json(
                { items: page.items.map(presentDevice), nextCursor: page.nextCursor },
                200,
            );
        },

        async recordDevice(c) {
            const body = c.req.valid("json");
            const device = await recordDevice(context, memberOf(c), {
                email: body.email,
                udid: body.udid,
                label: body.label,
                ...(body.model === undefined ? {} : { model: body.model }),
            });
            return c.json(presentDevice(device), 201);
        },

        async retryDeviceRegistration(c) {
            const { deviceId } = c.req.valid("param");
            const device = await retryDeviceRegistration(context, memberOf(c), deviceId);
            return c.json(presentDevice(device), 200);
        },
    };
}
