CREATE TABLE `apple_devices` (
	`udid` text PRIMARY KEY,
	`state` text NOT NULL,
	`apple_id` text,
	`detail` text,
	`attempts` integer NOT NULL,
	`next_attempt_at` integer NOT NULL,
	`lease_owner` text,
	`lease_until` integer,
	`enabled_at` integer,
	`updated_at` integer NOT NULL,
	CONSTRAINT "apple_devices_state" CHECK("state" in ('pending', 'processing', 'enabled', 'failed'))
);
--> statement-breakpoint
CREATE TABLE `device_enrollments` (
	`id` text PRIMARY KEY,
	`member_id` text NOT NULL,
	`challenge_hash` text NOT NULL UNIQUE,
	`return_to` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`completed_at` integer,
	`device_id` text,
	CONSTRAINT `fk_device_enrollments_member_id_user_id_fk` FOREIGN KEY (`member_id`) REFERENCES `user`(`id`),
	CONSTRAINT "device_enrollments_return_to" CHECK("return_to" in ('home', 'settings'))
);
--> statement-breakpoint
CREATE TABLE `devices` (
	`id` text PRIMARY KEY,
	`member_id` text NOT NULL,
	`udid` text NOT NULL,
	`label` text NOT NULL,
	`name` text,
	`model` text,
	`os_build` text,
	`enrolled_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`removed_at` integer,
	`pkg_ready_emailed_at` integer,
	CONSTRAINT `fk_devices_member_id_user_id_fk` FOREIGN KEY (`member_id`) REFERENCES `user`(`id`)
);
--> statement-breakpoint
CREATE TABLE `webhook_deliveries` (
	`id` text PRIMARY KEY,
	`endpoint_id` text NOT NULL,
	`dedupe_key` text NOT NULL UNIQUE,
	`event` text NOT NULL,
	`data` text NOT NULL,
	`state` text NOT NULL,
	`attempts` integer NOT NULL,
	`next_attempt_at` integer NOT NULL,
	`lease_owner` text,
	`lease_until` integer,
	`last_status` integer,
	`last_error` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT `fk_webhook_deliveries_endpoint_id_webhook_endpoints_id_fk` FOREIGN KEY (`endpoint_id`) REFERENCES `webhook_endpoints`(`id`) ON DELETE CASCADE,
	CONSTRAINT "webhook_deliveries_state" CHECK("state" in ('pending', 'delivered', 'failed', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE `webhook_endpoints` (
	`id` text PRIMARY KEY,
	`url` text NOT NULL,
	`events` text NOT NULL,
	`description` text,
	`enabled` integer NOT NULL,
	`secret_ciphertext` text NOT NULL,
	`secret_prefix` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `artifacts` ADD `extensions` text;--> statement-breakpoint
ALTER TABLE `artifacts` ADD `signing_certificates` text;--> statement-breakpoint
ALTER TABLE `artifacts` ADD `reprovisioned_at` integer;--> statement-breakpoint
ALTER TABLE `grants` ADD `storage_key` text;--> statement-breakpoint
ALTER TABLE `grants` ADD `sha256` text;--> statement-breakpoint
ALTER TABLE `grants` ADD `size` integer;--> statement-breakpoint
ALTER TABLE `allow_list` ADD `device_enrollment_skipped` integer DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX `apple_devices_due_idx` ON `apple_devices` (`state`,`next_attempt_at`);--> statement-breakpoint
CREATE INDEX `device_enrollments_member_idx` ON `device_enrollments` (`member_id`);--> statement-breakpoint
CREATE INDEX `device_enrollments_expires_idx` ON `device_enrollments` (`expires_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `devices_active_udid_unique` ON `devices` (`udid`) WHERE "devices"."removed_at" is null;--> statement-breakpoint
CREATE INDEX `devices_member_idx` ON `devices` (`member_id`,`removed_at`);--> statement-breakpoint
CREATE INDEX `devices_enrolled_idx` ON `devices` (`enrolled_at`,`id`);--> statement-breakpoint
CREATE INDEX `webhook_deliveries_due_idx` ON `webhook_deliveries` (`state`,`next_attempt_at`);--> statement-breakpoint
CREATE INDEX `webhook_deliveries_updated_idx` ON `webhook_deliveries` (`updated_at`,`id`);--> statement-breakpoint
CREATE INDEX `webhook_endpoints_created_idx` ON `webhook_endpoints` (`created_at`,`id`);