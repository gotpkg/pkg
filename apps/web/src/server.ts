import { runScheduled, serve } from "./workers/worker";

export { ApnsSender } from "./workers/apns-sender";

/** The server's Worker: pages, the API at /api, downloads at /dl, and the scheduled jobs. */
export default {
    fetch: (request, env, ctx) => serve(request, env, ctx),
    scheduled: (_controller, env, ctx) => ctx.waitUntil(runScheduled(env)),
} satisfies ExportedHandler<Env>;
