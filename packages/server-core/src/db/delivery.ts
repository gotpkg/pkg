import { sql } from "drizzle-orm";
import {
    check,
    index,
    integer,
    primaryKey,
    sqliteTable,
    text,
    unique,
} from "drizzle-orm/sqlite-core";

import { user } from "./auth-schema";
import { artifacts } from "./catalog";
import { timestamp } from "./columns";

/** Download capabilities for one artifact. Only the token's SHA-256 is stored. */
export const grants = sqliteTable(
    "grants",
    {
        tokenHash: text("token_hash").primaryKey(),
        artifactId: text("artifact_id")
            .notNull()
            .references(() => artifacts.id),
        memberId: text("member_id")
            .notNull()
            .references(() => user.id),
        /**
         * The IPA the artifact had when the grant was issued, which the grant keeps serving after
         * re-provisioning; null for grants issued before grants recorded it.
         */
        storageKey: text("storage_key"),
        sha256: text("sha256"),
        size: integer("size"),
        createdAt: timestamp("created_at").notNull(),
        expiresAt: timestamp("expires_at").notNull(),
    },
    table => [
        index("grants_member_idx").on(table.memberId),
        index("grants_expires_idx").on(table.expiresAt),
    ],
);

/** A member asked to install a build. Not evidence of installation. */
export const installationRequests = sqliteTable(
    "installation_requests",
    {
        id: text("id").primaryKey(),
        memberId: text("member_id")
            .notNull()
            .references(() => user.id),
        appId: text("app_id").notNull(),
        artifactId: text("artifact_id").notNull(),
        source: text("source", { enum: ["catalog", "update"] }).notNull(),
        requestedAt: timestamp("requested_at").notNull(),
    },
    table => [index("installation_requests_member_app_idx").on(table.memberId, table.appId)],
);

/** The latest launch report of one installation of an app that embeds the SDK. */
export const launchReports = sqliteTable(
    "launch_reports",
    {
        memberId: text("member_id")
            .notNull()
            .references(() => user.id),
        installationId: text("installation_id").notNull(),
        teamId: text("team_id").notNull(),
        bundleId: text("bundle_id").notNull(),
        version: text("version").notNull(),
        versionKey: text("version_key").notNull(),
        build: text("build").notNull(),
        buildKey: text("build_key").notNull(),
        osVersion: text("os_version").notNull(),
        firstSeenAt: timestamp("first_seen_at").notNull(),
        lastSeenAt: timestamp("last_seen_at").notNull(),
    },
    table => [
        primaryKey({ columns: [table.memberId, table.installationId] }),
        index("launch_reports_app_idx").on(table.teamId, table.bundleId),
        index("launch_reports_last_seen_idx").on(table.lastSeenAt),
    ],
);

/** One installation of the pkg app, as its member's client. */
export const clientInstallations = sqliteTable(
    "client_installations",
    {
        memberId: text("member_id")
            .notNull()
            .references(() => user.id),
        id: text("id").notNull(),
        createdAt: timestamp("created_at").notNull(),
        lastSeenAt: timestamp("last_seen_at").notNull(),
    },
    table => [primaryKey({ columns: [table.memberId, table.id] })],
);

/**
 * Shared update credentials, bound to a member, a pkg client installation and the configured pkg
 * signing team. Only the credential's SHA-256 is stored. A rotated credential keeps working
 * until `graceUntil`.
 */
export const updateCredentials = sqliteTable(
    "update_credentials",
    {
        id: text("id").primaryKey(),
        tokenHash: text("token_hash").notNull().unique(),
        memberId: text("member_id")
            .notNull()
            .references(() => user.id),
        clientInstallationId: text("client_installation_id").notNull(),
        teamId: text("team_id").notNull(),
        createdAt: timestamp("created_at").notNull(),
        expiresAt: timestamp("expires_at").notNull(),
        graceUntil: timestamp("grace_until"),
        revokedAt: timestamp("revoked_at"),
    },
    table => [
        index("update_credentials_client_idx").on(table.memberId, table.clientInstallationId),
    ],
);

/** One pkg installation's APNs registration. A device token belongs to one subscription. */
export const pushSubscriptions = sqliteTable(
    "push_subscriptions",
    {
        id: text("id").primaryKey(),
        memberId: text("member_id")
            .notNull()
            .references(() => user.id),
        clientInstallationId: text("client_installation_id").notNull(),
        token: text("token").notNull(),
        environment: text("environment", { enum: ["development", "production"] }).notNull(),
        topic: text("topic").notNull(),
        /** Base64 AES-256 key the client sent; seals each notification's details for it. */
        contentKey: text("content_key"),
        createdAt: timestamp("created_at").notNull(),
        updatedAt: timestamp("updated_at").notNull(),
    },
    table => [
        unique("push_subscriptions_client_unique").on(table.memberId, table.clientInstallationId),
        unique("push_subscriptions_token_unique").on(table.token, table.environment),
    ],
);

/** Per-recipient notification deliveries, drained under leases with bounded retries. */
export const notificationOutbox = sqliteTable(
    "notification_outbox",
    {
        id: text("id").primaryKey(),
        /** One delivery per publication and subscription, however often it is enqueued. */
        dedupeKey: text("dedupe_key").notNull().unique(),
        appId: text("app_id").notNull(),
        artifactId: text("artifact_id").notNull(),
        memberId: text("member_id")
            .notNull()
            .references(() => user.id),
        subscriptionId: text("subscription_id").notNull(),
        environment: text("environment", { enum: ["development", "production"] }).notNull(),
        state: text("state", {
            enum: ["pending", "delivered", "failed", "token-invalidated", "cancelled"],
        }).notNull(),
        attempts: integer("attempts").notNull(),
        nextAttemptAt: timestamp("next_attempt_at").notNull(),
        leaseOwner: text("lease_owner"),
        leaseUntil: timestamp("lease_until"),
        lastError: text("last_error"),
        createdAt: timestamp("created_at").notNull(),
        updatedAt: timestamp("updated_at").notNull(),
    },
    table => [
        index("notification_outbox_due_idx").on(table.state, table.nextAttemptAt),
        index("notification_outbox_updated_idx").on(table.updatedAt, table.id),
    ],
);

/**
 * Always empty. A guarded write inserts a row exactly when its condition fails, and the check
 * constraint then aborts the whole atomic unit. D1 batches cannot branch, so this is how a
 * compare-and-set or single-use redemption stops the statements that follow it.
 */
export const writeGuard = sqliteTable(
    "write_guard",
    { failed: integer("failed").notNull() },
    table => [check("write_guard_condition_failed", sql`${table.failed} = 0`)],
);
