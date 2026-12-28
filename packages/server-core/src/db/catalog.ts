import { sql } from "drizzle-orm";
import {
    type AnySQLiteColumn,
    check,
    index,
    integer,
    primaryKey,
    sqliteTable,
    text,
    unique,
} from "drizzle-orm/sqlite-core";

import type { Compatibility, CompatibilityChange } from "../ipa/compatibility";
import type { DeviceFamily, SigningMode } from "../ipa/inspection";
import { timestamp } from "./columns";

/** An app, identified within the server by signing team and bundle identifier. */
export const apps = sqliteTable(
    "apps",
    {
        id: text("id").primaryKey(),
        teamId: text("team_id").notNull(),
        bundleId: text("bundle_id").notNull(),
        name: text("name").notNull(),
        description: text("description"),
        currentArtifactId: text("current_artifact_id").references(
            (): AnySQLiteColumn => artifacts.id,
        ),
        artworkKey: text("artwork_key"),
        createdAt: timestamp("created_at").notNull(),
        updatedAt: timestamp("updated_at").notNull(),
    },
    table => [
        unique("apps_team_bundle_unique").on(table.teamId, table.bundleId),
        index("apps_name_idx").on(table.name, table.id),
    ],
);

/**
 * One immutable published IPA. Version and build keys are the numeric sort keys, so the unique
 * constraint holds for equivalent pairs such as 1.0 and 1.0.0, withdrawn artifacts included.
 */
export const artifacts = sqliteTable(
    "artifacts",
    {
        id: text("id").primaryKey(),
        appId: text("app_id")
            .notNull()
            .references(() => apps.id),
        sha256: text("sha256").notNull(),
        size: integer("size").notNull(),
        version: text("version").notNull(),
        versionKey: text("version_key").notNull(),
        build: text("build").notNull(),
        buildKey: text("build_key").notNull(),
        name: text("name").notNull(),
        minimumOS: text("minimum_os").notNull(),
        supportedDevices: text("supported_devices", { mode: "json" })
            .$type<DeviceFamily[]>()
            .notNull(),
        signingMode: text("signing_mode", { enum: ["development", "ad-hoc"] }).notNull(),
        profileExpiresAt: timestamp("profile_expires_at").notNull(),
        compatibility: text("compatibility", { mode: "json" }).$type<Compatibility>().notNull(),
        compatibilityChanges: text("compatibility_changes", { mode: "json" })
            .$type<CompatibilityChange[]>()
            .notNull(),
        provisionedDevices: text("provisioned_devices", { mode: "json" })
            .$type<string[]>()
            .notNull(),
        /** The app extensions' bundle IDs and profiles; null for builds published before they were read. */
        extensions: text("extensions", { mode: "json" }).$type<ExtensionProfile[]>(),
        /** Serial numbers (uppercase hex) of the certificates the app's profile allows; null before they were read. */
        signingCertificates: text("signing_certificates", { mode: "json" }).$type<string[]>(),
        notes: text("notes").notNull(),
        /** Changes when re-provisioning replaces the IPA. */
        storageKey: text("storage_key").notNull().unique(),
        publishedAt: timestamp("published_at").notNull(),
        publishedBy: text("published_by").notNull(),
        withdrawnAt: timestamp("withdrawn_at"),
        reprovisionedAt: timestamp("reprovisioned_at"),
        /** The app's presence scheme when the build registers it; null when not, or never inspected. */
        presenceScheme: text("presence_scheme"),
        /** When the server last read the build's URL schemes; null for builds published before it did. */
        presenceSchemeInspectedAt: timestamp("presence_scheme_inspected_at"),
    },
    table => [
        unique("artifacts_release_unique").on(table.appId, table.versionKey, table.buildKey),
        index("artifacts_app_sha256_idx").on(table.appId, table.sha256),
        check("artifacts_signing_mode", sql`${table.signingMode} in ('development', 'ad-hoc')`),
    ],
);

/**
 * A private, resumable staging area for one IPA. `assembledAt` marks the parts joined and the
 * whole digest verified; `inspection` holds what the IPA's metadata said.
 */
export const uploads = sqliteTable(
    "uploads",
    {
        id: text("id").primaryKey(),
        idempotencyKey: text("idempotency_key").notNull().unique(),
        size: integer("size").notNull(),
        sha256: text("sha256").notNull(),
        partSize: integer("part_size").notNull(),
        partCount: integer("part_count").notNull(),
        storageKey: text("storage_key").notNull().unique(),
        multipartId: text("multipart_id").notNull(),
        state: text("state", { enum: ["staged", "published", "expired", "aborted"] }).notNull(),
        assembledAt: timestamp("assembled_at"),
        inspection: text("inspection", { mode: "json" }).$type<StoredInspection>(),
        artworkKey: text("artwork_key"),
        createdBy: text("created_by").notNull(),
        createdAt: timestamp("created_at").notNull(),
        expiresAt: timestamp("expires_at").notNull(),
        artifactId: text("artifact_id").references(() => artifacts.id),
        /** When the private bytes of an upload no artifact uses were deleted; retried until set. */
        bytesDiscardedAt: timestamp("bytes_discarded_at"),
    },
    table => [
        index("uploads_state_expires_idx").on(table.state, table.expiresAt),
        check(
            "uploads_state",
            sql`${table.state} in ('staged', 'published', 'expired', 'aborted')`,
        ),
        check(
            "uploads_published_has_artifact",
            sql`${table.state} <> 'published' or ${table.artifactId} is not null`,
        ),
    ],
);

export const uploadParts = sqliteTable(
    "upload_parts",
    {
        uploadId: text("upload_id")
            .notNull()
            .references(() => uploads.id, { onDelete: "cascade" }),
        partNumber: integer("part_number").notNull(),
        size: integer("size").notNull(),
        sha256: text("sha256").notNull(),
        /** What storage returned for the part, needed to complete the multipart write. */
        tag: text("tag").notNull(),
        receivedAt: timestamp("received_at").notNull(),
    },
    table => [primaryKey({ columns: [table.uploadId, table.partNumber] })],
);

/** The parts of an inspection publication needs, kept so a retried publication skips the IPA. */
export interface StoredInspection {
    readonly teamId: string;
    readonly bundleId: string;
    readonly name: string;
    readonly version: string;
    readonly build: string;
    readonly minimumOS: string;
    readonly supportedDevices: DeviceFamily[];
    readonly signingMode: SigningMode;
    readonly profileExpiresAt: string;
    readonly provisionedDevices: string[];
    readonly compatibility: Compatibility;
    /** Absent in inspections stored before extensions were read. */
    readonly extensions?: ExtensionProfile[];
    readonly signingCertificates?: string[];
    /** Null when the app does not register its presence scheme; absent in inspections stored before it was read. */
    readonly presenceScheme?: string | null;
}

/** An embedded app extension and the devices its own provisioning profile lists. */
export interface ExtensionProfile {
    readonly bundleId: string;
    readonly provisionedDevices: string[];
    readonly profileExpiresAt: string;
    /** Its executable's compatibility entitlements; absent for builds stored before they were read. */
    readonly compatibility?: Compatibility;
}
