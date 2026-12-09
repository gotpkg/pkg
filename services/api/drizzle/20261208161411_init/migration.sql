CREATE TABLE `account` (
	`id` text PRIMARY KEY,
	`account_id` text NOT NULL,
	`provider_id` text NOT NULL,
	`user_id` text NOT NULL,
	`access_token` text,
	`refresh_token` text,
	`id_token` text,
	`access_token_expires_at` integer,
	`refresh_token_expires_at` integer,
	`scope` text,
	`password` text,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT `fk_account_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `oauth_access_token` (
	`id` text PRIMARY KEY,
	`token` text NOT NULL UNIQUE,
	`client_id` text NOT NULL,
	`session_id` text,
	`user_id` text,
	`reference_id` text,
	`authorization_code_id` text,
	`resources` text,
	`requested_user_info_claims` text,
	`refresh_id` text,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`revoked` integer,
	`confirmation` text,
	`scopes` text NOT NULL,
	CONSTRAINT `fk_oauth_access_token_client_id_oauth_client_client_id_fk` FOREIGN KEY (`client_id`) REFERENCES `oauth_client`(`client_id`) ON DELETE CASCADE,
	CONSTRAINT `fk_oauth_access_token_session_id_session_id_fk` FOREIGN KEY (`session_id`) REFERENCES `session`(`id`) ON DELETE SET NULL,
	CONSTRAINT `fk_oauth_access_token_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_oauth_access_token_refresh_id_oauth_refresh_token_id_fk` FOREIGN KEY (`refresh_id`) REFERENCES `oauth_refresh_token`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `oauth_client` (
	`id` text PRIMARY KEY,
	`client_id` text NOT NULL UNIQUE,
	`client_secret` text,
	`client_discovery_id` text,
	`disabled` integer DEFAULT false,
	`skip_consent` integer,
	`enable_end_session` integer,
	`subject_type` text,
	`scopes` text,
	`client_credentials_scopes` text DEFAULT '[]',
	`user_id` text,
	`created_at` integer,
	`updated_at` integer,
	`name` text,
	`uri` text,
	`icon` text,
	`contacts` text,
	`tos` text,
	`policy` text,
	`software_id` text,
	`software_version` text,
	`software_statement` text,
	`redirect_uris` text NOT NULL,
	`post_logout_redirect_uris` text,
	`backchannel_logout_uri` text,
	`backchannel_logout_session_required` integer,
	`token_endpoint_auth_method` text,
	`application_type` text,
	`jwks` text,
	`jwks_uri` text,
	`grant_types` text,
	`response_types` text,
	`require_pkce` integer,
	`dpop_bound_access_tokens` integer DEFAULT false,
	`reference_id` text,
	`metadata` text,
	CONSTRAINT `fk_oauth_client_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `oauth_client_assertion` (
	`id` text PRIMARY KEY,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `oauth_client_resource` (
	`id` text PRIMARY KEY,
	`client_id` text NOT NULL,
	`resource_id` text NOT NULL,
	`metadata` text,
	`created_at` integer,
	CONSTRAINT `fk_oauth_client_resource_client_id_oauth_client_client_id_fk` FOREIGN KEY (`client_id`) REFERENCES `oauth_client`(`client_id`) ON DELETE CASCADE,
	CONSTRAINT `fk_oauth_client_resource_resource_id_oauth_resource_identifier_fk` FOREIGN KEY (`resource_id`) REFERENCES `oauth_resource`(`identifier`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `oauth_consent` (
	`id` text PRIMARY KEY,
	`client_id` text NOT NULL,
	`user_id` text,
	`reference_id` text,
	`resources` text,
	`requested_user_info_claims` text,
	`scopes` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT `fk_oauth_consent_client_id_oauth_client_client_id_fk` FOREIGN KEY (`client_id`) REFERENCES `oauth_client`(`client_id`) ON DELETE CASCADE,
	CONSTRAINT `fk_oauth_consent_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `oauth_refresh_token` (
	`id` text PRIMARY KEY,
	`token` text NOT NULL UNIQUE,
	`client_id` text NOT NULL,
	`session_id` text,
	`user_id` text NOT NULL,
	`reference_id` text,
	`authorization_code_id` text,
	`resources` text,
	`requested_user_info_claims` text,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`revoked` integer,
	`rotated_at` integer,
	`rotation_replay_response` text,
	`rotation_replay_expires_at` integer,
	`auth_time` integer,
	`confirmation` text,
	`scopes` text NOT NULL,
	CONSTRAINT `fk_oauth_refresh_token_client_id_oauth_client_client_id_fk` FOREIGN KEY (`client_id`) REFERENCES `oauth_client`(`client_id`) ON DELETE CASCADE,
	CONSTRAINT `fk_oauth_refresh_token_session_id_session_id_fk` FOREIGN KEY (`session_id`) REFERENCES `session`(`id`) ON DELETE SET NULL,
	CONSTRAINT `fk_oauth_refresh_token_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `oauth_resource` (
	`id` text PRIMARY KEY,
	`identifier` text NOT NULL UNIQUE,
	`name` text NOT NULL,
	`access_token_ttl` integer,
	`refresh_token_ttl` integer,
	`signing_algorithm` text,
	`signing_key_id` text,
	`allowed_scopes` text,
	`custom_claims` text,
	`dpop_bound_access_tokens_required` integer DEFAULT false,
	`disabled` integer DEFAULT false,
	`created_at` integer,
	`updated_at` integer,
	`policy_version` integer DEFAULT 1,
	`metadata` text
);
--> statement-breakpoint
CREATE TABLE `passkey` (
	`id` text PRIMARY KEY,
	`name` text,
	`public_key` text NOT NULL,
	`user_id` text NOT NULL,
	`credential_id` text NOT NULL,
	`counter` integer NOT NULL,
	`device_type` text NOT NULL,
	`backed_up` integer NOT NULL,
	`transports` text,
	`created_at` integer,
	`aaguid` text,
	CONSTRAINT `fk_passkey_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `rate_limit` (
	`id` text PRIMARY KEY,
	`key` text NOT NULL UNIQUE,
	`count` integer NOT NULL,
	`last_request` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `session` (
	`id` text PRIMARY KEY,
	`expires_at` integer NOT NULL,
	`token` text NOT NULL UNIQUE,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_at` integer NOT NULL,
	`ip_address` text,
	`user_agent` text,
	`user_id` text NOT NULL,
	CONSTRAINT `fk_session_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `two_factor` (
	`id` text PRIMARY KEY,
	`secret` text NOT NULL,
	`backup_codes` text NOT NULL,
	`user_id` text NOT NULL,
	`verified` integer DEFAULT true,
	`failed_verification_count` integer DEFAULT 0,
	`locked_until` integer,
	CONSTRAINT `fk_two_factor_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `user` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`email` text NOT NULL UNIQUE,
	`email_verified` integer DEFAULT false NOT NULL,
	`image` text,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`username` text UNIQUE,
	`display_username` text,
	`two_factor_enabled` integer DEFAULT false
);
--> statement-breakpoint
CREATE TABLE `verification` (
	`id` text PRIMARY KEY,
	`identifier` text NOT NULL,
	`value` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `apps` (
	`id` text PRIMARY KEY,
	`team_id` text NOT NULL,
	`bundle_id` text NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`current_artifact_id` text,
	`artwork_key` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT `fk_apps_current_artifact_id_artifacts_id_fk` FOREIGN KEY (`current_artifact_id`) REFERENCES `artifacts`(`id`),
	CONSTRAINT `apps_team_bundle_unique` UNIQUE(`team_id`,`bundle_id`)
);
--> statement-breakpoint
CREATE TABLE `artifacts` (
	`id` text PRIMARY KEY,
	`app_id` text NOT NULL,
	`sha256` text NOT NULL,
	`size` integer NOT NULL,
	`version` text NOT NULL,
	`version_key` text NOT NULL,
	`build` text NOT NULL,
	`build_key` text NOT NULL,
	`name` text NOT NULL,
	`minimum_os` text NOT NULL,
	`supported_devices` text NOT NULL,
	`signing_mode` text NOT NULL,
	`profile_expires_at` integer NOT NULL,
	`compatibility` text NOT NULL,
	`compatibility_changes` text NOT NULL,
	`provisioned_devices` text NOT NULL,
	`notes` text NOT NULL,
	`storage_key` text NOT NULL UNIQUE,
	`published_at` integer NOT NULL,
	`published_by` text NOT NULL,
	`withdrawn_at` integer,
	CONSTRAINT `fk_artifacts_app_id_apps_id_fk` FOREIGN KEY (`app_id`) REFERENCES `apps`(`id`),
	CONSTRAINT `artifacts_release_unique` UNIQUE(`app_id`,`version_key`,`build_key`),
	CONSTRAINT "artifacts_signing_mode" CHECK("signing_mode" in ('development', 'ad-hoc'))
);
--> statement-breakpoint
CREATE TABLE `upload_parts` (
	`upload_id` text NOT NULL,
	`part_number` integer NOT NULL,
	`size` integer NOT NULL,
	`sha256` text NOT NULL,
	`tag` text NOT NULL,
	`received_at` integer NOT NULL,
	CONSTRAINT `upload_parts_pk` PRIMARY KEY(`upload_id`, `part_number`),
	CONSTRAINT `fk_upload_parts_upload_id_uploads_id_fk` FOREIGN KEY (`upload_id`) REFERENCES `uploads`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `uploads` (
	`id` text PRIMARY KEY,
	`idempotency_key` text NOT NULL UNIQUE,
	`size` integer NOT NULL,
	`sha256` text NOT NULL,
	`part_size` integer NOT NULL,
	`part_count` integer NOT NULL,
	`storage_key` text NOT NULL UNIQUE,
	`multipart_id` text NOT NULL,
	`state` text NOT NULL,
	`assembled_at` integer,
	`inspection` text,
	`artwork_key` text,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`artifact_id` text,
	`bytes_discarded_at` integer,
	CONSTRAINT `fk_uploads_artifact_id_artifacts_id_fk` FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`),
	CONSTRAINT "uploads_state" CHECK("state" in ('staged', 'published', 'expired', 'aborted')),
	CONSTRAINT "uploads_published_has_artifact" CHECK("state" <> 'published' or "artifact_id" is not null)
);
--> statement-breakpoint
CREATE TABLE `client_installations` (
	`member_id` text NOT NULL,
	`id` text NOT NULL,
	`created_at` integer NOT NULL,
	`last_seen_at` integer NOT NULL,
	CONSTRAINT `client_installations_pk` PRIMARY KEY(`member_id`, `id`),
	CONSTRAINT `fk_client_installations_member_id_user_id_fk` FOREIGN KEY (`member_id`) REFERENCES `user`(`id`)
);
--> statement-breakpoint
CREATE TABLE `grants` (
	`token_hash` text PRIMARY KEY,
	`artifact_id` text NOT NULL,
	`member_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	CONSTRAINT `fk_grants_artifact_id_artifacts_id_fk` FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`),
	CONSTRAINT `fk_grants_member_id_user_id_fk` FOREIGN KEY (`member_id`) REFERENCES `user`(`id`)
);
--> statement-breakpoint
CREATE TABLE `installation_requests` (
	`id` text PRIMARY KEY,
	`member_id` text NOT NULL,
	`app_id` text NOT NULL,
	`artifact_id` text NOT NULL,
	`source` text NOT NULL,
	`requested_at` integer NOT NULL,
	CONSTRAINT `fk_installation_requests_member_id_user_id_fk` FOREIGN KEY (`member_id`) REFERENCES `user`(`id`)
);
--> statement-breakpoint
CREATE TABLE `launch_reports` (
	`member_id` text NOT NULL,
	`installation_id` text NOT NULL,
	`team_id` text NOT NULL,
	`bundle_id` text NOT NULL,
	`version` text NOT NULL,
	`version_key` text NOT NULL,
	`build` text NOT NULL,
	`build_key` text NOT NULL,
	`os_version` text NOT NULL,
	`first_seen_at` integer NOT NULL,
	`last_seen_at` integer NOT NULL,
	CONSTRAINT `launch_reports_pk` PRIMARY KEY(`member_id`, `installation_id`),
	CONSTRAINT `fk_launch_reports_member_id_user_id_fk` FOREIGN KEY (`member_id`) REFERENCES `user`(`id`)
);
--> statement-breakpoint
CREATE TABLE `notification_outbox` (
	`id` text PRIMARY KEY,
	`dedupe_key` text NOT NULL UNIQUE,
	`app_id` text NOT NULL,
	`artifact_id` text NOT NULL,
	`member_id` text NOT NULL,
	`subscription_id` text NOT NULL,
	`environment` text NOT NULL,
	`state` text NOT NULL,
	`attempts` integer NOT NULL,
	`next_attempt_at` integer NOT NULL,
	`lease_owner` text,
	`lease_until` integer,
	`last_error` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT `fk_notification_outbox_member_id_user_id_fk` FOREIGN KEY (`member_id`) REFERENCES `user`(`id`)
);
--> statement-breakpoint
CREATE TABLE `push_subscriptions` (
	`id` text PRIMARY KEY,
	`member_id` text NOT NULL,
	`client_installation_id` text NOT NULL,
	`token` text NOT NULL,
	`environment` text NOT NULL,
	`topic` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT `fk_push_subscriptions_member_id_user_id_fk` FOREIGN KEY (`member_id`) REFERENCES `user`(`id`),
	CONSTRAINT `push_subscriptions_client_unique` UNIQUE(`member_id`,`client_installation_id`),
	CONSTRAINT `push_subscriptions_token_unique` UNIQUE(`token`,`environment`)
);
--> statement-breakpoint
CREATE TABLE `update_credentials` (
	`id` text PRIMARY KEY,
	`token_hash` text NOT NULL UNIQUE,
	`member_id` text NOT NULL,
	`client_installation_id` text NOT NULL,
	`team_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`grace_until` integer,
	`revoked_at` integer,
	CONSTRAINT `fk_update_credentials_member_id_user_id_fk` FOREIGN KEY (`member_id`) REFERENCES `user`(`id`)
);
--> statement-breakpoint
CREATE TABLE `write_guard` (
	`failed` integer NOT NULL,
	CONSTRAINT "write_guard_condition_failed" CHECK("failed" = 0)
);
--> statement-breakpoint
CREATE TABLE `allow_list` (
	`email` text PRIMARY KEY,
	`role` text NOT NULL,
	`state` text NOT NULL,
	`member_id` text UNIQUE,
	`added_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT `fk_allow_list_member_id_user_id_fk` FOREIGN KEY (`member_id`) REFERENCES `user`(`id`),
	CONSTRAINT "allow_list_role" CHECK("role" in ('member', 'administrator')),
	CONSTRAINT "allow_list_state" CHECK("state" in ('invited', 'active', 'disabled')),
	CONSTRAINT "allow_list_joined_has_member" CHECK("state" = 'invited' or "member_id" is not null)
);
--> statement-breakpoint
CREATE TABLE `audit_receipts` (
	`id` text PRIMARY KEY,
	`action` text NOT NULL,
	`actor` text NOT NULL,
	`subject` text NOT NULL,
	`details` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `automation_credentials` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`token_hash` text NOT NULL UNIQUE,
	`prefix` text NOT NULL,
	`created_by` text NOT NULL,
	`app_ids` text,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`last_used_at` integer,
	`revoked_at` integer,
	CONSTRAINT `fk_automation_credentials_created_by_user_id_fk` FOREIGN KEY (`created_by`) REFERENCES `user`(`id`)
);
--> statement-breakpoint
CREATE TABLE `invitations` (
	`id` text PRIMARY KEY,
	`email` text NOT NULL,
	`token_hash` text NOT NULL UNIQUE,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`consumed_at` integer,
	`superseded_at` integer,
	`withdrawn_at` integer
);
--> statement-breakpoint
CREATE TABLE `profile_images` (
	`member_id` text PRIMARY KEY,
	`storage_key` text NOT NULL UNIQUE,
	`content_type` text NOT NULL,
	`size` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT `fk_profile_images_member_id_user_id_fk` FOREIGN KEY (`member_id`) REFERENCES `user`(`id`)
);
--> statement-breakpoint
CREATE INDEX `account_userId_idx` ON `account` (`user_id`);--> statement-breakpoint
CREATE INDEX `oauthAccessToken_clientId_idx` ON `oauth_access_token` (`client_id`);--> statement-breakpoint
CREATE INDEX `oauthAccessToken_sessionId_idx` ON `oauth_access_token` (`session_id`);--> statement-breakpoint
CREATE INDEX `oauthAccessToken_userId_idx` ON `oauth_access_token` (`user_id`);--> statement-breakpoint
CREATE INDEX `oauthAccessToken_authorizationCodeId_idx` ON `oauth_access_token` (`authorization_code_id`);--> statement-breakpoint
CREATE INDEX `oauthAccessToken_refreshId_idx` ON `oauth_access_token` (`refresh_id`);--> statement-breakpoint
CREATE INDEX `oauthClient_userId_idx` ON `oauth_client` (`user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `oauthClientResource_clientId_resourceId_uidx` ON `oauth_client_resource` (`client_id`,`resource_id`);--> statement-breakpoint
CREATE INDEX `oauthClientResource_clientId_idx` ON `oauth_client_resource` (`client_id`);--> statement-breakpoint
CREATE INDEX `oauthClientResource_resourceId_idx` ON `oauth_client_resource` (`resource_id`);--> statement-breakpoint
CREATE INDEX `oauthConsent_clientId_idx` ON `oauth_consent` (`client_id`);--> statement-breakpoint
CREATE INDEX `oauthConsent_userId_idx` ON `oauth_consent` (`user_id`);--> statement-breakpoint
CREATE INDEX `oauthRefreshToken_clientId_idx` ON `oauth_refresh_token` (`client_id`);--> statement-breakpoint
CREATE INDEX `oauthRefreshToken_sessionId_idx` ON `oauth_refresh_token` (`session_id`);--> statement-breakpoint
CREATE INDEX `oauthRefreshToken_userId_idx` ON `oauth_refresh_token` (`user_id`);--> statement-breakpoint
CREATE INDEX `oauthRefreshToken_authorizationCodeId_idx` ON `oauth_refresh_token` (`authorization_code_id`);--> statement-breakpoint
CREATE INDEX `passkey_userId_idx` ON `passkey` (`user_id`);--> statement-breakpoint
CREATE INDEX `passkey_credentialID_idx` ON `passkey` (`credential_id`);--> statement-breakpoint
CREATE INDEX `session_userId_idx` ON `session` (`user_id`);--> statement-breakpoint
CREATE INDEX `twoFactor_secret_idx` ON `two_factor` (`secret`);--> statement-breakpoint
CREATE INDEX `twoFactor_userId_idx` ON `two_factor` (`user_id`);--> statement-breakpoint
CREATE INDEX `verification_identifier_idx` ON `verification` (`identifier`);--> statement-breakpoint
CREATE INDEX `apps_name_idx` ON `apps` (`name`,`id`);--> statement-breakpoint
CREATE INDEX `artifacts_app_sha256_idx` ON `artifacts` (`app_id`,`sha256`);--> statement-breakpoint
CREATE INDEX `uploads_state_expires_idx` ON `uploads` (`state`,`expires_at`);--> statement-breakpoint
CREATE INDEX `grants_member_idx` ON `grants` (`member_id`);--> statement-breakpoint
CREATE INDEX `grants_expires_idx` ON `grants` (`expires_at`);--> statement-breakpoint
CREATE INDEX `installation_requests_member_app_idx` ON `installation_requests` (`member_id`,`app_id`);--> statement-breakpoint
CREATE INDEX `launch_reports_app_idx` ON `launch_reports` (`team_id`,`bundle_id`);--> statement-breakpoint
CREATE INDEX `launch_reports_last_seen_idx` ON `launch_reports` (`last_seen_at`);--> statement-breakpoint
CREATE INDEX `notification_outbox_due_idx` ON `notification_outbox` (`state`,`next_attempt_at`);--> statement-breakpoint
CREATE INDEX `notification_outbox_updated_idx` ON `notification_outbox` (`updated_at`,`id`);--> statement-breakpoint
CREATE INDEX `update_credentials_client_idx` ON `update_credentials` (`member_id`,`client_installation_id`);--> statement-breakpoint
CREATE INDEX `audit_receipts_created_idx` ON `audit_receipts` (`created_at`);--> statement-breakpoint
CREATE INDEX `automation_credentials_created_idx` ON `automation_credentials` (`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `invitations_email_idx` ON `invitations` (`email`);