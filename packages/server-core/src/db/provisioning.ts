import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

import { user } from "./auth-schema";
import { timestamp } from "./columns";

/**
 * A device enrolled to a member, by UDID (uppercase). Removal keeps the row, so generated profiles
 * can tell a device a member removed from one the operator registered without enrolling it; a UDID
 * has at most one device that is not removed.
 */
export const devices = sqliteTable(
    "devices",
    {
        id: text("id").primaryKey(),
        memberId: text("member_id")
            .notNull()
            .references(() => user.id),
        udid: text("udid").notNull(),
        label: text("label").notNull(),
        /** What the device reported when it enrolled; null when an administrator recorded it. */
        name: text("name"),
        model: text("model"),
        osBuild: text("os_build"),
        enrolledAt: timestamp("enrolled_at").notNull(),
        updatedAt: timestamp("updated_at").notNull(),
        removedAt: timestamp("removed_at"),
        /** When the member was told pkg's current build covers this device; set once. */
        pkgReadyEmailedAt: timestamp("pkg_ready_emailed_at"),
    },
    table => [
        uniqueIndex("devices_active_udid_unique")
            .on(table.udid)
            .where(sql`${table.removedAt} is null`),
        index("devices_member_idx").on(table.memberId, table.removedAt),
        index("devices_enrolled_idx").on(table.enrolledAt, table.id),
    ],
);

/**
 * A UDID's registration with the operator's Apple team, separate from whom it is enrolled to.
 * Due rows are leased by one registration run at a time.
 */
export const appleDevices = sqliteTable(
    "apple_devices",
    {
        udid: text("udid").primaryKey(),
        state: text("state", { enum: ["pending", "processing", "enabled", "failed"] }).notNull(),
        /** App Store Connect's device resource ID, once known. */
        appleId: text("apple_id"),
        /** Apple's explanation of a failure, or the last transient error. */
        detail: text("detail"),
        attempts: integer("attempts").notNull(),
        nextAttemptAt: timestamp("next_attempt_at").notNull(),
        leaseOwner: text("lease_owner"),
        leaseUntil: timestamp("lease_until"),
        enabledAt: timestamp("enabled_at"),
        updatedAt: timestamp("updated_at").notNull(),
    },
    table => [
        index("apple_devices_due_idx").on(table.state, table.nextAttemptAt),
        check(
            "apple_devices_state",
            sql`${table.state} in ('pending', 'processing', 'enabled', 'failed')`,
        ),
    ],
);

/** A short-lived, single-use enrollment. Only the challenge's SHA-256 is stored. */
export const deviceEnrollments = sqliteTable(
    "device_enrollments",
    {
        id: text("id").primaryKey(),
        memberId: text("member_id")
            .notNull()
            .references(() => user.id),
        challengeHash: text("challenge_hash").notNull().unique(),
        returnTo: text("return_to", { enum: ["home", "settings"] }).notNull(),
        createdAt: timestamp("created_at").notNull(),
        expiresAt: timestamp("expires_at").notNull(),
        completedAt: timestamp("completed_at"),
        deviceId: text("device_id"),
    },
    table => [
        index("device_enrollments_member_idx").on(table.memberId),
        index("device_enrollments_expires_idx").on(table.expiresAt),
        check("device_enrollments_return_to", sql`${table.returnTo} in ('home', 'settings')`),
    ],
);
