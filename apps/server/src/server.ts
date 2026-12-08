import {
    drainNotifications,
    parseStoreConfig,
    runMaintenance,
    type StoreContext,
} from "@gotpkg/store-core";

import { openStoreRuntime, type StoreRuntimeOptions } from "./runtime/store-runtime";
import type { ScheduledTask } from "./scheduler";
import { type RunningStore, type ServeStoreOptions, serveStore } from "./serve-store";

export type { PageContext, PageHandler } from "./http/request-handler";
export type { RunningStore } from "./serve-store";

export interface StoreServerOptions
    extends Omit<ServeStoreOptions, "config" | "tasks">, StoreRuntimeOptions {
    /** STORE_*, PORT and STORE_DATA_DIR, validated with the store's shared schema. */
    env: Readonly<Record<string, string | undefined>>;
}

const NOTIFICATION_DRAIN_INTERVAL_MS = 15_000;
const MAINTENANCE_INTERVAL_MS = 60 * 60_000;

/**
 * The standalone store: validates configuration, migrates the database, then serves /api, /dl
 * and the web app's pages while draining the notification outbox and running maintenance.
 */
export async function startStoreServer(options: StoreServerOptions): Promise<RunningStore> {
    const config = parseStoreConfig(options.env, "node");
    const runtime = openStoreRuntime(config, options);
    try {
        return await serveStore(runtime, {
            ...options,
            config,
            tasks: storeTasks(runtime.context),
        });
    } catch (error) {
        await runtime.close();
        throw error;
    }
}

/** The same jobs the Workers scheduled handler runs; leases make overlapping drains safe. */
function storeTasks(context: StoreContext): ScheduledTask[] {
    return [
        {
            name: "notification delivery",
            everyMs: NOTIFICATION_DRAIN_INTERVAL_MS,
            run: async () => {
                await drainNotifications(context);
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
