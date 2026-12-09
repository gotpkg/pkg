import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

import { user } from "./auth-schema";
import { timestamp } from "./columns";

/** Who may hold an account. Addresses are stored trimmed and lowercased. */
export const allowList = sqliteTable(
    "allow_list",
    {
        email: text("email").primaryKey(),
        role: text("role", { enum: ["member", "administrator"] }).notNull(),
        state: text("state", { enum: ["invited", "active", "disabled"] }).notNull(),
        /** Set once the address joined; kept when the account is disabled or re-invited. */
        memberId: text("member_id")
            .unique()
            .references(() => user.id),
        /** The member said their iPhone is already registered, so the home page skips enrollment. */
        deviceEnrollmentSkipped: integer("device_enrollment_skipped", { mode: "boolean" })
            .notNull()
            .default(false),
        addedAt: timestamp("added_at").notNull(),
        updatedAt: timestamp("updated_at").notNull(),
    },
    table => [
        check("allow_list_role", sql`${table.role} in ('member', 'administrator')`),
        check("allow_list_state", sql`${table.state} in ('invited', 'active', 'disabled')`),
        check(
            "allow_list_joined_has_member",
            sql`${table.state} = 'invited' or ${table.memberId} is not null`,
        ),
    ],
);

/** Single-use invitation links. Only the token's SHA-256 is stored. */
export const invitations = sqliteTable(
    "invitations",
    {
        id: text("id").primaryKey(),
        email: text("email").notNull(),
        tokenHash: text("token_hash").notNull().unique(),
        createdAt: timestamp("created_at").notNull(),
        expiresAt: timestamp("expires_at").notNull(),
        consumedAt: timestamp("consumed_at"),
        supersededAt: timestamp("superseded_at"),
        withdrawnAt: timestamp("withdrawn_at"),
    },
    table => [index("invitations_email_idx").on(table.email)],
);

/** A member's profile image, metadata removed, in artifact storage. */
export const profileImages = sqliteTable("profile_images", {
    memberId: text("member_id")
        .primaryKey()
        .references(() => user.id),
    storageKey: text("storage_key").notNull().unique(),
    contentType: text("content_type", { enum: ["image/jpeg", "image/png"] }).notNull(),
    size: integer("size").notNull(),
    updatedAt: timestamp("updated_at").notNull(),
});

/** Revocable, expiring publishing credentials; only the secret's SHA-256 is stored. */
export const automationCredentials = sqliteTable(
    "automation_credentials",
    {
        id: text("id").primaryKey(),
        name: text("name").notNull(),
        tokenHash: text("token_hash").notNull().unique(),
        /** The first characters of the secret, to recognize it. */
        prefix: text("prefix").notNull(),
        createdBy: text("created_by")
            .notNull()
            .references(() => user.id),
        /** Null: any app, including new ones. */
        appIds: text("app_ids", { mode: "json" }).$type<string[]>(),
        createdAt: timestamp("created_at").notNull(),
        expiresAt: timestamp("expires_at").notNull(),
        lastUsedAt: timestamp("last_used_at"),
        revokedAt: timestamp("revoked_at"),
    },
    table => [index("automation_credentials_created_idx").on(table.createdAt, table.id)],
);

/** What administrators and publishers did, for operators. */
export const auditReceipts = sqliteTable(
    "audit_receipts",
    {
        id: text("id").primaryKey(),
        action: text("action").notNull(),
        /** `member:<id>`, `automation:<id>` or `operator`. */
        actor: text("actor").notNull(),
        subject: text("subject").notNull(),
        details: text("details", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
        createdAt: timestamp("created_at").notNull(),
    },
    table => [index("audit_receipts_created_idx").on(table.createdAt)],
);
