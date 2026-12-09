import { mkdtemp, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";

import type { ContractHarness, HarnessFactory } from "@gotpkg/server-api/contract";
import { parseServerConfig } from "@gotpkg/server-core";
import {
    FakeAppleDeveloper,
    ManualClock,
    RecordingEmailSender,
    ScriptedNotificationDelivery,
    ScriptedWebhookTransport,
} from "@gotpkg/server-core/testing";

import { openServerRuntime } from "../runtime/server-runtime";
import { serveRuntime } from "../serve-runtime";

const migrations = fileURLToPath(new URL("../../../../services/api/drizzle", import.meta.url));
const LOOPBACK = "127.0.0.1";
const DEFAULT_CLIENT_ADDRESS = "192.0.2.10";

/**
 * Fresh Node servers for services/api's contract suite: SQLite and a data directory, plus whatever
 * storage `variables` select, served over real HTTP by the same server the image runs. The
 * suite's `x-test-client-address` reaches the server as a trusted proxy's X-Forwarded-For.
 */
export function nodeHarnessFactory(
    variables: Readonly<Record<string, string>> = {},
): HarnessFactory {
    return async setup => {
        const dataDir = await mkdtemp(join(tmpdir(), "server-contract-"));
        const config = parseServerConfig(
            {
                ...setup.variables,
                ...variables,
                PKG_SERVER_DATA_DIR: dataDir,
                PKG_SERVER_TRUSTED_PROXIES: LOOPBACK,
            },
            "node",
            setup.limits,
        );
        const clock = new ManualClock(setup.now);
        const email = new RecordingEmailSender();
        const notifications = new ScriptedNotificationDelivery();
        const apple = new FakeAppleDeveloper();
        const webhooks = new ScriptedWebhookTransport();
        const runtime = openServerRuntime(config, {
            migrations,
            clock,
            email,
            notifications,
            apple: setup.appleConfigured ? apple : null,
            webhooks,
            updateRateLimit: setup.updateRateLimit,
        });
        const server = await serveRuntime(runtime, {
            config,
            port: 0,
            hostname: LOOPBACK,
            tasks: [],
        });
        const harness: ContractHarness = {
            context: runtime.context,
            clock,
            email,
            notifications,
            apple,
            webhooks,
            fetch: request => forward(request, server.url),
            async dispose() {
                await server.stop();
                await rm(dataDir, { recursive: true, force: true });
            },
        };
        return harness;
    };
}

/**
 * Sends the suite's request over node:http rather than fetch, which would add Sec-Fetch-Mode and
 * Accept headers that change how Better Auth answers (JSON instead of a redirect).
 */
function forward(request: Request, serverUrl: URL): Promise<Response> {
    const { pathname, search } = new URL(request.url);
    const headers = new Headers(request.headers);
    const clientAddress = headers.get("x-test-client-address") ?? DEFAULT_CLIENT_ADDRESS;
    headers.delete("x-test-client-address");
    headers.delete("host");
    headers.set("x-forwarded-for", clientAddress);

    const { promise, resolve, reject } = Promise.withResolvers<Response>();
    const outgoing = httpRequest(
        new URL(`${pathname}${search}`, serverUrl),
        { method: request.method, headers: Object.fromEntries(headers) },
        incoming => {
            const status = incoming.statusCode ?? 500;
            const responseHeaders = new Headers();
            for (let index = 0; index < incoming.rawHeaders.length; index += 2) {
                responseHeaders.append(
                    incoming.rawHeaders[index]!,
                    incoming.rawHeaders[index + 1]!,
                );
            }
            const bodyless = request.method === "HEAD" || status === 204 || status === 304;
            const body = bodyless ? null : (Readable.toWeb(incoming) as ReadableStream<Uint8Array>);
            if (bodyless) incoming.resume();
            resolve(new Response(body, { status, headers: responseHeaders }));
        },
    );
    outgoing.on("error", reject);
    if (request.body === null) outgoing.end();
    else Readable.fromWeb(request.body).pipe(outgoing);
    return promise;
}
