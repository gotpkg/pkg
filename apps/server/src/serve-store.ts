import type { StoreConfig } from "@gotpkg/store-core";
import { serve } from "@remix-run/node-fetch-server";

import { CLIENT_ADDRESS_HEADER, createClientAddressResolver } from "./http/client-address";
import { createRequestHandler, type PageHandler } from "./http/request-handler";
import type { StoreRuntime } from "./runtime/store-runtime";
import { type ScheduledTask, startScheduler } from "./scheduler";

export interface ServeStoreOptions {
    config: StoreConfig;
    /** Defaults to the configured PORT; 0 picks a free port. */
    port?: number;
    /** Defaults to every interface. */
    hostname?: string;
    pages?: PageHandler;
    tasks: readonly ScheduledTask[];
}

export interface RunningStore {
    url: URL;
    /**
     * Stops accepting connections, lets requests and scheduled runs in progress finish, then
     * closes the runtime. A publication the API acknowledged was already committed; one still in
     * progress completes before the database closes.
     */
    stop(): Promise<void>;
}

/** Serves a store runtime over HTTP and runs its scheduled tasks until stopped. */
export async function serveStore(
    runtime: Pick<StoreRuntime, "api" | "close">,
    options: ServeStoreOptions,
): Promise<RunningStore> {
    const { config } = options;
    const handler = createRequestHandler({
        origin: config.public.origin,
        store: {
            origin: config.public.origin,
            name: config.public.name,
            pkgTeamId: config.public.pkgApp.teamId,
            pkgBundleId: config.public.pkgApp.bundleId,
        },
        api: runtime.api,
        pages: options.pages,
        clientAddressHeader: CLIENT_ADDRESS_HEADER,
        resolveClientAddress: createClientAddressResolver(config.node?.trustedProxies ?? []),
    });
    const server = await serve({
        fetch: handler,
        port: options.port ?? config.node?.port,
        hostname: options.hostname,
        onError: error => {
            console.error("Request failed:", error);
        },
    });
    const scheduler = startScheduler(options.tasks, (task, error) => {
        console.error(`Scheduled ${task} failed:`, error);
    });

    return {
        url: server.url,
        async stop() {
            await server.stop();
            await scheduler.stop();
            await runtime.close();
        },
    };
}
