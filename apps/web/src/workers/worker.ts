import { cf, finalize } from "@astrojs/cloudflare/fetch";
import { createServerApp } from "@gotpkg/server-api";
import { workersServerContext } from "@gotpkg/server-api/workers";
import type { ServerConfig, ServerContext } from "@gotpkg/server-core";
import {
    ConfigError,
    drainDeviceRegistrations,
    drainNotifications,
    drainWebhookDeliveries,
    parseServerConfig,
    runMaintenance,
} from "@gotpkg/server-core";

import { createEmailSender } from "#email-sender";
import { createNotificationDelivery } from "#notification-delivery";

import type { ServerInfo } from "../runtime/page-context";
import { renderPage } from "../runtime/render";

const CLIENT_ADDRESS = "cf-connecting-ip";

// One parse per isolate: `env` is the same object for every request an isolate serves.
const configs = new WeakMap<Env, ServerConfig>();

function serverConfig(env: Env): ServerConfig {
    let config = configs.get(env);
    if (config === undefined) {
        const variables = Object.fromEntries(
            Object.entries(env).filter(
                (entry): entry is [string, string] => typeof entry[1] === "string",
            ),
        );
        config = parseServerConfig(variables, "workers");
        configs.set(env, config);
    }
    return config;
}

async function serverContext(env: Env): Promise<ServerContext> {
    const config = serverConfig(env);
    return workersServerContext({
        config,
        d1: env.D1,
        r2: env.R2,
        email: createEmailSender(config, env.EMAIL),
        notifications: await createNotificationDelivery(env, config),
    });
}

function serverInfo(config: ServerConfig): ServerInfo {
    return {
        origin: config.public.origin,
        pkgTeamId: config.public.pkgApp.teamId,
        pkgBundleId: config.public.pkgApp.bundleId,
    };
}

function isApiPath(pathname: string): boolean {
    return pathname === "/api" || pathname.startsWith("/api/") || pathname.startsWith("/dl/");
}

/** Every request the Worker's assets do not answer: the API, downloads, and the pages. */
export async function serve(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    let context: ServerContext;
    try {
        context = await serverContext(env);
    } catch (error) {
        if (error instanceof ConfigError) {
            // The issues name variables, never values.
            console.error(error.message);
            return new Response(
                "This pkg server is not configured yet. Its operator can see why in the Worker's logs.\n",
                { status: 503, headers: { "content-type": "text/plain; charset=utf-8" } },
            );
        }
        throw error;
    }
    const api = createServerApp(context, { clientAddressHeader: CLIENT_ADDRESS });
    if (isApiPath(new URL(request.url).pathname)) {
        return api.fetch(request, undefined, ctx);
    }
    const clientAddress = request.headers.get(CLIENT_ADDRESS);
    return renderPage(
        request,
        {
            fetchApi: async inner => {
                // The API's rate limits count the visitor, not the Worker.
                if (clientAddress !== null) {
                    inner.headers.set(CLIENT_ADDRESS, clientAddress);
                }
                return api.fetch(inner, undefined, ctx);
            },
            server: serverInfo(context.config),
        },
        { before: state => cf(state, env, ctx), finish: finalize },
    );
}

/**
 * The cron trigger: deliver queued notifications, register devices with Apple (which can queue
 * webhook events), deliver webhooks, then expire and delete what is due.
 */
export async function runScheduled(env: Env): Promise<void> {
    const context = await serverContext(env);
    const delivered = await drainNotifications(context);
    const registered = await drainDeviceRegistrations(context);
    const webhooks = await drainWebhookDeliveries(context);
    const maintained = await runMaintenance(context);
    console.log(
        JSON.stringify({
            event: "scheduled",
            notifications: delivered,
            registrations: registered,
            webhooks,
            maintenance: maintained,
        }),
    );
}
