import type { ServerContext } from "@gotpkg/server-core";
import type { MiddlewareHandler } from "hono";

import { Hono } from "hono";
import { csrf } from "hono/csrf";
import { createMiddleware } from "hono/factory";

import type { ApiEnv } from "./api/env";
import type { OpenApiDocument } from "./api/openapi";
import type { RateLimitRule } from "./api/rate-limit";

import { type MiddlewareFor, registerBinaryRoutes } from "./api/binary";
import { buildCanonicalDocument } from "./api/canonical";
import { registerEnrollmentRoutes } from "./api/enrollment";
import { problemForError } from "./api/errors";
import { createRoutes } from "./api/generated/hono.gen";
import { catalogHandlers } from "./api/handlers/catalog";
import { clientHandlers } from "./api/handlers/clients";
import { deviceHandlers } from "./api/handlers/devices";
import { discoveryHandlers } from "./api/handlers/discovery";
import { groupHandlers } from "./api/handlers/groups";
import { memberHandlers } from "./api/handlers/members";
import { provisioningHandlers } from "./api/handlers/provisioning";
import { publishingHandlers } from "./api/handlers/publishing";
import { reprovisioningHandlers } from "./api/handlers/reprovisioning";
import { updateHandlers } from "./api/handlers/updates";
import { webhookHandlers } from "./api/handlers/webhooks";
import { problem } from "./api/problem";
import { consumeRateLimit, UPDATE_RATE_LIMIT } from "./api/rate-limit";
import { securityMiddleware } from "./api/security";
import { createAuth } from "./auth/auth";
import { createDownloads } from "./dl/routes";

export type ServerAppOptions = {
    /**
     * The request header carrying the client's address, which the harness sets and the client
     * cannot: `cf-connecting-ip` on Workers.
     */
    clientAddressHeader: string;
    /** The update protocol's budget per credential. Tests lower it. */
    updateRateLimit?: RateLimitRule;
};

/**
 * The server's HTTP surface: the API under /api (Better Auth under /api/auth) and the download
 * capabilities under /dl. Paths outside those two are left to whoever mounts it.
 */
export function createServerApp(context: ServerContext, options: ServerAppOptions): Hono {
    const app = new Hono();
    app.route("/api", createApi(context, options));
    app.route("/dl", createDownloads(context));
    return app;
}

function createApi(context: ServerContext, options: ServerAppOptions): Hono<ApiEnv> {
    const auth = createAuth({ context, clientAddressHeader: options.clientAddressHeader });
    const { origin } = context.config.public;
    const rateRule = options.updateRateLimit ?? UPDATE_RATE_LIMIT;
    const middlewareFor: MiddlewareFor = operation => {
        const security = securityMiddleware(context, auth, operation.security, operation.id);
        const isUpdateProtocol = operation.security.some(
            requirement => "updateCredential" in requirement,
        );
        return isUpdateProtocol ? [...security, updateRateLimit(context, rateRule)] : security;
    };

    let canonical: Promise<OpenApiDocument> | undefined;
    const api = new Hono<ApiEnv>();
    api.use(privateResponses, sameOriginBrowsers(origin));
    api.on(["GET", "POST"], "/auth/*", c => auth.handler(c.req.raw));
    api.get("/openapi.json", async c => {
        canonical ??= buildCanonicalDocument(auth);
        return c.json(await canonical);
    });
    registerBinaryRoutes(api, context, middlewareFor);
    registerEnrollmentRoutes(api, context);
    api.route(
        "/",
        createRoutes<ApiEnv>(
            {
                ...discoveryHandlers(context),
                ...memberHandlers(context),
                ...groupHandlers(context),
                ...catalogHandlers(context),
                ...publishingHandlers(context),
                ...clientHandlers(context),
                ...updateHandlers(context),
                ...deviceHandlers(context),
                ...provisioningHandlers(context),
                ...reprovisioningHandlers(context),
                ...webhookHandlers(context),
            },
            { middleware: middlewareFor },
        ),
    );
    // A route rather than `notFound`: a parent app's not-found handler wins over a mounted app's.
    api.all("*", () =>
        problem(404, "resource.not-found", "Not Found", "The API has no such operation."),
    );
    api.onError(problemForError);
    return api;
}

/** API answers hold private data; nothing may cache them unless a handler says otherwise. */
const privateResponses = createMiddleware(async (c, next) => {
    await next();
    if (!c.res.headers.has("Cache-Control")) {
        c.res.headers.set("Cache-Control", "private, no-store");
    }
});

/**
 * Unsafe browser requests must come from the server's own origin. Hono's csrf() refuses a request
 * whose body a cross-site form could send unless `Sec-Fetch-Site` says same-origin or `Origin` is
 * the server's; a JSON or binary body would need a CORS preflight, which the API never grants.
 * A request carrying neither header is not a browser's (the native app, the CLI, scripts), so it
 * skips the check.
 */
function sameOriginBrowsers(origin: string): MiddlewareHandler {
    const browserCsrf = csrf({ origin });
    return createMiddleware((c, next) =>
        c.req.header("Origin") === undefined && c.req.header("Sec-Fetch-Site") === undefined
            ? next()
            : browserCsrf(c, next),
    );
}

function updateRateLimit(context: ServerContext, rule: RateLimitRule): MiddlewareHandler<ApiEnv> {
    return createMiddleware<ApiEnv>(async (c, next) => {
        const caller = c.var.caller;
        const key = `pkg-update:${caller.kind === "update" ? caller.update.credentialId : "unknown"}`;
        const retryAfter = await consumeRateLimit(
            context.persistence.db,
            key,
            context.clock.now(),
            rule,
        );
        if (retryAfter !== null) {
            return problem(429, "rate-limited", "Too Many Requests", "Check again later.", {
                "Retry-After": String(retryAfter),
            });
        }
        await next();
    });
}
