import {
    drainDeviceRegistrations,
    drainNotifications,
    drainWebhookDeliveries,
    parseServerConfig,
    runMaintenance,
    type ServerContext,
} from "@gotpkg/server-core";

import { openServerRuntime, type ServerRuntimeOptions } from "./runtime/server-runtime";
import type { ScheduledTask } from "./scheduler";
import { type RunningServer, type ServeRuntimeOptions, serveRuntime } from "./serve-runtime";

export type { PageContext, PageHandler } from "./http/request-handler";
export type { RunningServer } from "./serve-runtime";

export interface PkgServerOptions
    extends Omit<ServeRuntimeOptions, "config" | "tasks">, ServerRuntimeOptions {
    /** PKG_SERVER_*, PORT and PKG_SERVER_DATA_DIR, validated with the server's shared schema. */
    env: Readonly<Record<string, string | undefined>>;
}

const NOTIFICATION_DRAIN_INTERVAL_MS = 15_000;
const MAINTENANCE_INTERVAL_MS = 60 * 60_000;
const PROVISIONING_INTERVAL_MS = 60_000;

/**
 * The standalone server: validates configuration, migrates the database, then serves /api, /dl
 * and the web app's pages while draining the notification outbox, registering devices with Apple,
 * delivering webhooks and running maintenance.
 */
export async function startPkgServer(options: PkgServerOptions): Promise<RunningServer> {
    const config = parseServerConfig(options.env, "node");
    const runtime = openServerRuntime(config, options);
    try {
        return await serveRuntime(runtime, {
            ...options,
            config,
            tasks: serverTasks(runtime.context),
        });
    } catch (error) {
        await runtime.close();
        throw error;
    }
}

/** The same jobs the Workers scheduled handler runs; leases make overlapping drains safe. */
function serverTasks(context: ServerContext): ScheduledTask[] {
    return [
        {
            name: "notification delivery",
            everyMs: NOTIFICATION_DRAIN_INTERVAL_MS,
            run: async () => {
                await drainNotifications(context);
            },
        },
        {
            name: "device registration",
            everyMs: PROVISIONING_INTERVAL_MS,
            run: async () => {
                await drainDeviceRegistrations(context);
            },
        },
        {
            name: "webhook delivery",
            everyMs: PROVISIONING_INTERVAL_MS,
            run: async () => {
                await drainWebhookDeliveries(context);
            },
        },
        {
            name: "maintenance",
            everyMs: MAINTENANCE_INTERVAL_MS,
            run: async () => {
                await runMaintenance(context);
            },
        },
    ];
}
