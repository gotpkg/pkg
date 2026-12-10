// The contract suite's harness on Workers: D1 (one batch per atomic write) and R2. The test file's
// D1 database and R2 bucket are wiped before each fresh server.
import { parseServerConfig } from "@gotpkg/server-core";
import {
    FakeAppleDeveloper,
    ManualClock,
    RecordingEmailSender,
    ScriptedNotificationDelivery,
    ScriptedWebhookTransport,
} from "@gotpkg/server-core/testing";
import { env } from "cloudflare:workers";

import type { HarnessFactory } from "./harness";

import { createServerApp } from "../app";
import { workersServerContext } from "../workers";

/** A harness factory over the test file's D1 database and an R2 bucket (the binding by default). */
export function workersFactory(r2: R2Bucket = env.R2): HarnessFactory {
    return async setup => {
        await wipe(env.D1, env.R2);
        const clock = new ManualClock(setup.now);
        const email = new RecordingEmailSender();
        const notifications = new ScriptedNotificationDelivery();
        const apple = new FakeAppleDeveloper();
        const webhooks = new ScriptedWebhookTransport();
        const context = {
            ...workersServerContext({
                config: parseServerConfig(setup.variables, "workers", setup.limits),
                d1: env.D1,
                r2,
                email,
                notifications,
                apple: setup.appleConfigured ? apple : null,
                webhooks,
            }),
            clock,
        };
        const app = createServerApp(context, {
            clientAddressHeader: "cf-connecting-ip",
            updateRateLimit: setup.updateRateLimit,
        });
        return {
            context,
            clock,
            email,
            notifications,
            apple,
            webhooks,
            async fetch(request) {
                const headers = new Headers(request.headers);
                headers.set(
                    "cf-connecting-ip",
                    headers.get("x-test-client-address") ?? "192.0.2.1",
                );
                headers.delete("x-test-client-address");
                return app.fetch(new Request(request, { headers }));
            },
            async dispose() {},
        };
    };
}

/** An empty server: every table but the migration log emptied, every object deleted. */
async function wipe(d1: D1Database, r2: R2Bucket): Promise<void> {
    const tables = await d1
        .prepare(
            "select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '_cf_%' and name <> 'd1_migrations'",
        )
        .all<{ name: string }>();
    await d1.batch([
        d1.prepare("PRAGMA defer_foreign_keys = on"),
        ...tables.results.map(table => d1.prepare(`delete from "${table.name}"`)),
    ]);
    for (let listed = await r2.list(); ; listed = await r2.list({ cursor: listed.cursor })) {
        if (listed.objects.length > 0) {
            await r2.delete(listed.objects.map(object => object.key));
        }
        if (!listed.truncated) {
            break;
        }
    }
}
