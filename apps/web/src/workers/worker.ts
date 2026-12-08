import { getContainer } from "@cloudflare/containers";
import { createStoreApp } from "@gotpkg/store-api";
import { workersStoreContext } from "@gotpkg/store-api/workers";
import type { NotificationDelivery, StoreConfig, StoreContext } from "@gotpkg/store-core";
import {
    ConfigError,
    drainNotifications,
    parseStoreConfig,
    runMaintenance,
} from "@gotpkg/store-core";
import { createContainerNotificationDelivery } from "@gotpkg/store-server/apns/container-client";

import { createEmailSender } from "#email-sender";

import type { StoreInfo } from "../pages/page-context";
import { renderPage } from "../pages/render";
import { apnsSenderSecret } from "./apns-sender-secret";

const CLIENT_ADDRESS = "cf-connecting-ip";

// One parse per isolate: `env` is the same object for every request an isolate serves.
const configs = new WeakMap<Env, StoreConfig>();

function storeConfig(env: Env): StoreConfig {
    let config = configs.get(env);
    if (config === undefined) {
        const variables = Object.fromEntries(
            Object.entries(env).filter(
                (entry): entry is [string, string] => typeof entry[1] === "string",
            ),
        );
        config = parseStoreConfig(variables, "workers");
        configs.set(env, config);
    }
    return config;
}

async function notifications(env: Env, config: StoreConfig): Promise<NotificationDelivery | null> {
    if (config.private.apns === null) {
        return null;
    }
    const sender = getContainer(env.APNS_SENDER);
    return createContainerNotificationDelivery({
        fetch: request => sender.fetch(request),
        secret: await apnsSenderSecret(config.private.authSecret),
    });
}

async function storeContext(env: Env): Promise<StoreContext> {
    const config = storeConfig(env);
    return workersStoreContext({
        config,
        d1: env.D1,
        r2: env.R2,
        email: createEmailSender(config),
        notifications: await notifications(env, config),
    });
}

function storeInfo(config: StoreConfig): StoreInfo {
    return {
        origin: config.public.origin,
        name: config.public.name,
        pkgTeamId: config.public.pkgApp.teamId,
        pkgBundleId: config.public.pkgApp.bundleId,
    };
}

function isApiPath(pathname: string): boolean {
    return pathname === "/api" || pathname.startsWith("/api/") || pathname.startsWith("/dl/");
}

/** Every request the Worker's assets do not answer: the API, downloads, and the pages. */
export async function serve(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    let context: StoreContext;
    try {
        context = await storeContext(env);
    } catch (error) {
        if (error instanceof ConfigError) {
            // The issues name variables, never values.
            console.error(error.message);
            return new Response(
                "This store is not configured yet. Its operator can see why in the Worker's logs.\n",
                { status: 503, headers: { "content-type": "text/plain; charset=utf-8" } },
            );
        }
        throw error;
    }
    const api = createStoreApp(context, { clientAddressHeader: CLIENT_ADDRESS });
    if (isApiPath(new URL(request.url).pathname)) {
        return api.fetch(request, undefined, ctx);
    }
    const clientAddress = request.headers.get(CLIENT_ADDRESS);
    return renderPage(request, {
        fetchApi: async inner => {
            // The API's rate limits count the visitor, not the Worker.
            if (clientAddress !== null) {
                inner.headers.set(CLIENT_ADDRESS, clientAddress);
            }
            return api.fetch(inner, undefined, ctx);
        },
        store: storeInfo(context.config),
    });
}

/** The cron trigger: deliver queued notifications, then expire and delete what is due. */
export async function runScheduled(env: Env): Promise<void> {
    const context = await storeContext(env);
    const delivered = await drainNotifications(context);
    const maintained = await runMaintenance(context);
    console.log(
        JSON.stringify({ event: "scheduled", notifications: delivered, maintenance: maintained }),
    );
}
