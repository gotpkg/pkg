CREATE TABLE `app_groups` (
	`app_id` text NOT NULL,
	`group_id` text NOT NULL,
	CONSTRAINT `app_groups_pk` PRIMARY KEY(`app_id`, `group_id`),
	CONSTRAINT `fk_app_groups_app_id_apps_id_fk` FOREIGN KEY (`app_id`) REFERENCES `apps`(`id`)
);
--> statement-breakpoint
CREATE TABLE `group_members` (
	`group_id` text NOT NULL,
	`email` text NOT NULL,
	`added_at` integer NOT NULL,
	CONSTRAINT `group_members_pk` PRIMARY KEY(`group_id`, `email`),
	CONSTRAINT `fk_group_members_group_id_groups_id_fk` FOREIGN KEY (`group_id`) REFERENCES `groups`(`id`),
	CONSTRAINT `fk_group_members_email_allow_list_email_fk` FOREIGN KEY (`email`) REFERENCES `allow_list`(`email`)
);
--> statement-breakpoint
CREATE TABLE `groups` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`name_key` text NOT NULL UNIQUE,
	`description` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `app_groups_group_idx` ON `app_groups` (`group_id`);--> statement-breakpoint
CREATE INDEX `group_members_email_idx` ON `group_members` (`email`);--> statement-breakpoint
-- Upgrading changes nothing for anyone: every existing app starts with the built-in All members group.
INSERT INTO `app_groups` (`app_id`, `group_id`) SELECT `id`, 'all-members' FROM `apps`;
