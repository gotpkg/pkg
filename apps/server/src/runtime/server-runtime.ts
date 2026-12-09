import { mkdirSync } from "node:fs";
import { join } from "node:path";

import {
    authRevocation,
    configuredAppleDeveloper,
    createServerApp,
    fetchWebhookTransport,
    resendEmailSender,
    type ServerAppOptions,
} from "@gotpkg/server-api";
import type {
    AppleDeveloper,
    ArtifactStorage,
    Clock,
    EmailSender,
    NotificationDelivery,
    ServerConfig,
    ServerContext,
    WebhookTransport,
} from "@gotpkg/server-core";

import { createApnsSender } from "../apns/sender";
import { CLIENT_ADDRESS_HEADER } from "../http/client-address";
import { openSqlitePersistence } from "../persistence/sqlite";
import { filesystemStorage } from "../storage/filesystem";
import { s3Storage } from "../storage/s3";
import { developmentEmailSender } from "./development-email";
import { nodeRandom, nodeSha256, systemClock } from "./node-ports";

export interface ServerContextOptions {
    /** services/api/drizzle, applied before anything reads the database. */
    migrations: string;
    clock?: Clock;
    email?: EmailSender;
    notifications?: NotificationDelivery;
    /** Replaces App Store Connect, or its absence (null). */
    apple?: AppleDeveloper | null;
    webhooks?: WebhookTransport;
}

export interface ServerRuntimeOptions extends ServerContextOptions {
    /** The update protocol's budget per credential; tests lower it. */
    updateRateLimit?: ServerAppOptions["updateRateLimit"];
}

export interface OpenServerContext {
    context: ServerContext;
    /** Closes APNs connections and the database; call after the last use of `context`. */
    close(): Promise<void>;
}

export interface ServerRuntime extends OpenServerContext {
    /** The API app: /api and /dl. */
    api: (request: Request) => Promise<Response>;
}

/** The server's dependencies on Node, from validated configuration, with its database migrated. */
export function openServerContext(
    config: ServerConfig,
    options: ServerContextOptions,
): OpenServerContext {
    if (config.node === null) throw new Error("The Node harness needs Node configuration.");
    mkdirSync(config.node.dataDir, { recursive: true });
    const sqlite = openSqlitePersistence({
        path: join(config.node.dataDir, "server.sqlite"),
        migrations: options.migrations,
    });
    const apns =
        options.notifications === undefined && config.private.apns !== null
            ? createApnsSender({
                  credentials: config.private.apns,
                  topic: config.public.pkgApp.bundleId,
              })
            : null;
    return {
        context: {
            config,
            persistence: sqlite.persistence,
            storage: artifactStorage(config, config.node.dataDir),
            clock: options.clock ?? systemClock,
            sha256: nodeSha256,
            random: nodeRandom,
            email: options.email ?? emailSender(config),
            notifications: options.notifications ?? apns,
            authRevocation: authRevocation(sqlite.persistence),
            apple: options.apple === undefined ? configuredAppleDeveloper(config) : options.apple,
            webhooks: options.webhooks ?? fetchWebhookTransport(),
        },
        async close() {
            await apns?.close();
            sqlite.close();
        },
    };
}

/** The server's context and its API app. */
export function openServerRuntime(
    config: ServerConfig,
    options: ServerRuntimeOptions,
): ServerRuntime {
    const opened = openServerContext(config, options);
    const app = createServerApp(opened.context, {
        clientAddressHeader: CLIENT_ADDRESS_HEADER,
        updateRateLimit: options.updateRateLimit,
    });
    return { ...opened, api: async request => app.fetch(request) };
}

function artifactStorage(config: ServerConfig, dataDir: string): ArtifactStorage {
    if (config.private.s3 !== null) return s3Storage(config.private.s3);
    return filesystemStorage(join(dataDir, "artifacts"));
}

function emailSender(config: ServerConfig): EmailSender {
    const email = config.private.email;
    // On Node the configuration holds a Resend key exactly when it holds a sender.
    if (email === null || email.resendApiKey === null) return developmentEmailSender;
    return resendEmailSender({ apiKey: email.resendApiKey, from: email.from });
}
