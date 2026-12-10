import { index, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

import { apps } from "./catalog";
import { timestamp } from "./columns";
import { allowList } from "./membership";

/** A custom member group. The built-in All members group has no row. */
export const groups = sqliteTable("groups", {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    /** The name trimmed and lowercased: unique, so names match without regard to case. */
    nameKey: text("name_key").notNull().unique(),
    description: text("description"),
    createdAt: timestamp("created_at").notNull(),
    updatedAt: timestamp("updated_at").notNull(),
});

/** The invited or active addresses a custom group lists. */
export const groupMembers = sqliteTable(
    "group_members",
    {
        groupId: text("group_id")
            .notNull()
            .references(() => groups.id),
        email: text("email")
            .notNull()
            .references(() => allowList.email),
        addedAt: timestamp("added_at").notNull(),
    },
    table => [
        primaryKey({ columns: [table.groupId, table.email] }),
        index("group_members_email_idx").on(table.email),
    ],
);

/**
 * The groups that may download an app: a custom group's ID, or `all-members` for the built-in
 * group, which is why `group_id` references no table. An app without rows is administrator-only.
 */
export const appGroups = sqliteTable(
    "app_groups",
    {
        appId: text("app_id")
            .notNull()
            .references(() => apps.id),
        groupId: text("group_id").notNull(),
    },
    table => [
        primaryKey({ columns: [table.appId, table.groupId] }),
        index("app_groups_group_idx").on(table.groupId),
    ],
);
