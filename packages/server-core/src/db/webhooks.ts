import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

import { timestamp } from "./columns";

export type WebhookEventType = "device.enrolled" | "device.enabled" | "reprovision.needed";

/**
 * Where signed webhook deliveries go. The secret is kept encrypted, since the server signs with
 * it; its prefix identifies it.
 */
export const webhookEndpoints = sqliteTable(
    "webhook_endpoints",
    {
        id: text("id").primaryKey(),
        url: text("url").notNull(),
        events: text("events", { mode: "json" }).$type<WebhookEventType[]>().notNull(),
        description: text("description"),
        enabled: integer("enabled", { mode: "boolean" }).notNull(),
        /** base64 of AES-256-GCM's nonce, ciphertext and tag, under a key from the auth secret. */
        secretCiphertext: text("secret_ciphertext").notNull(),
        secretPrefix: text("secret_prefix").notNull(),
        createdAt: timestamp("created_at").notNull(),
        updatedAt: timestamp("updated_at").notNull(),
    },
    table => [index("webhook_endpoints_created_idx").on(table.createdAt, table.id)],
);

/**
 * One event for one endpoint, drained under leases with bounded retries. `data` is the event's
 * `data` object; the body is built from the row at each attempt, so retries send the same body.
 */
export const webhookDeliveries = sqliteTable(
    "webhook_deliveries",
    {
        id: text("id").primaryKey(),
        endpointId: text("endpoint_id")
            .notNull()
            .references(() => webhookEndpoints.id, { onDelete: "cascade" }),
        /** One delivery per event and endpoint, however often the event is recorded. */
        dedupeKey: text("dedupe_key").notNull().unique(),
        event: text("event").notNull(),
        data: text("data", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
        state: text("state", { enum: ["pending", "delivered", "failed", "cancelled"] }).notNull(),
        attempts: integer("attempts").notNull(),
        nextAttemptAt: timestamp("next_attempt_at").notNull(),
        leaseOwner: text("lease_owner"),
        leaseUntil: timestamp("lease_until"),
        lastStatus: integer("last_status"),
        lastError: text("last_error"),
        createdAt: timestamp("created_at").notNull(),
        updatedAt: timestamp("updated_at").notNull(),
    },
    table => [
        index("webhook_deliveries_due_idx").on(table.state, table.nextAttemptAt),
        index("webhook_deliveries_updated_idx").on(table.updatedAt, table.id),
        check(
            "webhook_deliveries_state",
            sql`${table.state} in ('pending', 'delivered', 'failed', 'cancelled')`,
        ),
    ],
);
