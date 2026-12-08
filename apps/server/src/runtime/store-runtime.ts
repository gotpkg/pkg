import { mkdirSync } from "node:fs";
import { join } from "node:path";

import {
    authRevocation,
    createStoreApp,
    resendEmailSender,
    type StoreAppOptions,
} from "@gotpkg/store-api";
import type {
    ArtifactStorage,
    Clock,
    EmailSender,
    NotificationDelivery,
    StoreConfig,
    StoreContext,
} from "@gotpkg/store-core";

import { createApnsSender } from "../apns/sender";
import { CLIENT_ADDRESS_HEADER } from "../http/client-address";
import { openSqlitePersistence } from "../persistence/sqlite";
import { filesystemStorage } from "../storage/filesystem";
import { s3Storage } from "../storage/s3";
import { developmentEmailSender } from "./development-email";
import { nodeRandom, nodeSha256, systemClock } from "./node-ports";

export interface StoreContextOptions {
    /** services/api/drizzle, applied before anything reads the database. */
    migrations: string;
    clock?: Clock;
    email?: EmailSender;
    notifications?: NotificationDelivery;
}

export interface StoreRuntimeOptions extends StoreContextOptions {
    /** The update protocol's budget per credential; tests lower it. */
    updateRateLimit?: StoreAppOptions["updateRateLimit"];
}

export interface OpenStoreContext {
    context: StoreContext;
    /** Closes APNs connections and the database; call after the last use of `context`. */
    close(): Promise<void>;
}

export interface StoreRuntime extends OpenStoreContext {
    /** The API app: /api and /dl. */
    api: (request: Request) => Promise<Response>;
}

/** The store's dependencies on Node, from validated configuration, with its database migrated. */
export function openStoreContext(
    config: StoreConfig,
    options: StoreContextOptions,
): OpenStoreContext {
    if (config.node === null) throw new Error("The Node harness needs Node configuration.");
    mkdirSync(config.node.dataDir, { recursive: true });
    const sqlite = openSqlitePersistence({
        path: join(config.node.dataDir, "store.sqlite"),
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
        },
        async close() {
            await apns?.close();
            sqlite.close();
        },
    };
}

/** The store's context and its API app. */
export function openStoreRuntime(config: StoreConfig, options: StoreRuntimeOptions): StoreRuntime {
    const opened = openStoreContext(config, options);
    const app = createStoreApp(opened.context, {
        clientAddressHeader: CLIENT_ADDRESS_HEADER,
        updateRateLimit: options.updateRateLimit,
    });
    return { ...opened, api: async request => app.fetch(request) };
}

function artifactStorage(config: StoreConfig, dataDir: string): ArtifactStorage {
    if (config.private.s3 !== null) return s3Storage(config.private.s3);
    return filesystemStorage(join(dataDir, "artifacts"));
}

function emailSender(config: StoreConfig): EmailSender {
    const email = config.private.email;
    // On Node the configuration holds a Resend key exactly when it holds a sender.
    if (email === null || email.resendApiKey === null) return developmentEmailSender;
    return resendEmailSender({ apiKey: email.resendApiKey, from: email.from });
}
