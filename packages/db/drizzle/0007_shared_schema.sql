CREATE TABLE `auth_pending` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`purpose` text NOT NULL,
	`key_hash` text NOT NULL,
	`ip_hash` text NOT NULL,
	`state` text NOT NULL,
	`nonce` text,
	`verifier_sealed` text NOT NULL,
	`session_hash` text,
	`payload` text DEFAULT '{}' NOT NULL,
	`expires_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `auth_pending_key_idx` ON `auth_pending` (`purpose`,`key_hash`);--> statement-breakpoint
CREATE INDEX `auth_pending_ip_idx` ON `auth_pending` (`ip_hash`);--> statement-breakpoint
CREATE INDEX `auth_pending_expires_idx` ON `auth_pending` (`expires_at`);--> statement-breakpoint
CREATE TABLE `login_attempts` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`key_hash` text NOT NULL,
	`kind` text NOT NULL,
	`window_start` text NOT NULL,
	`count` integer DEFAULT 0 NOT NULL,
	`locked_until` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `login_attempts_key_idx` ON `login_attempts` (`kind`,`key_hash`);--> statement-breakpoint
CREATE INDEX `login_attempts_window_idx` ON `login_attempts` (`window_start`);--> statement-breakpoint
CREATE TABLE `notification_deliveries` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`channel` text NOT NULL,
	`event_kind` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` text,
	`last_error_code` text,
	`card_id` text,
	`run_id` text,
	`approval_id` text,
	`alert_code` text
);
--> statement-breakpoint
CREATE INDEX `notification_deliveries_due` ON `notification_deliveries` (`status`,`next_attempt_at`);--> statement-breakpoint
CREATE INDEX `notification_deliveries_created` ON `notification_deliveries` (`created_at`);--> statement-breakpoint
CREATE INDEX `notification_deliveries_status_updated` ON `notification_deliveries` (`status`,`updated_at`);--> statement-breakpoint
CREATE TABLE `password_resets` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`user_id` text NOT NULL,
	`token_hash` text NOT NULL,
	`expires_at` text NOT NULL,
	`used_at` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `password_resets_token_hash_unique` ON `password_resets` (`token_hash`);--> statement-breakpoint
CREATE INDEX `password_resets_user_id_idx` ON `password_resets` (`user_id`);--> statement-breakpoint
CREATE TABLE `sync_boards` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`source_id` text NOT NULL,
	`external_board_id` text NOT NULL,
	`name` text NOT NULL,
	`last_seen_at` text NOT NULL,
	`state` text DEFAULT 'proposed' NOT NULL,
	FOREIGN KEY (`source_id`) REFERENCES `sync_sources`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sync_boards_source_external` ON `sync_boards` (`source_id`,`external_board_id`);--> statement-breakpoint
CREATE INDEX `sync_boards_source_state` ON `sync_boards` (`source_id`,`state`);--> statement-breakpoint
CREATE TABLE `sync_conflicts` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`link_id` text NOT NULL,
	`item_id` text NOT NULL,
	`field` text NOT NULL,
	`state` text DEFAULT 'open' NOT NULL,
	`local_hash` text NOT NULL,
	`external_hash` text NOT NULL,
	`external_version` text,
	`resolution` text,
	`resolved_at` text,
	FOREIGN KEY (`link_id`) REFERENCES `sync_links`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`item_id`) REFERENCES `sync_items`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `sync_conflicts_link_state` ON `sync_conflicts` (`link_id`,`state`);--> statement-breakpoint
CREATE INDEX `sync_conflicts_item` ON `sync_conflicts` (`item_id`);--> statement-breakpoint
CREATE INDEX `sync_conflicts_resolved` ON `sync_conflicts` (`state`,`resolved_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `sync_conflicts_open_field` ON `sync_conflicts` (`item_id`,`field`) WHERE "sync_conflicts"."state" = 'open';--> statement-breakpoint
CREATE TABLE `sync_items` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`link_id` text NOT NULL,
	`external_id` text NOT NULL,
	`card_id` text,
	`external_version` text,
	`local_version` text,
	`base_hashes` text DEFAULT '{}' NOT NULL,
	`last_synced_at` text NOT NULL,
	FOREIGN KEY (`link_id`) REFERENCES `sync_links`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`card_id`) REFERENCES `cards`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sync_items_link_external` ON `sync_items` (`link_id`,`external_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `sync_items_link_card` ON `sync_items` (`link_id`,`card_id`);--> statement-breakpoint
CREATE INDEX `sync_items_card` ON `sync_items` (`card_id`);--> statement-breakpoint
CREATE TABLE `sync_links` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`source_id` text NOT NULL,
	`board_id` text NOT NULL,
	`project_id` text NOT NULL,
	`direction` text DEFAULT 'import' NOT NULL,
	`mapping` text NOT NULL,
	`conflict_rule` text DEFAULT 'manual' NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`cursor` text,
	`last_run_at` text,
	`next_run_at` text,
	`last_error_code` text,
	FOREIGN KEY (`source_id`) REFERENCES `sync_sources`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`board_id`) REFERENCES `sync_boards`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sync_links_board_project` ON `sync_links` (`board_id`,`project_id`);--> statement-breakpoint
CREATE INDEX `sync_links_project` ON `sync_links` (`project_id`);--> statement-breakpoint
CREATE INDEX `sync_links_source` ON `sync_links` (`source_id`);--> statement-breakpoint
CREATE INDEX `sync_links_due` ON `sync_links` (`status`,`next_run_at`);--> statement-breakpoint
CREATE TABLE `sync_outbox` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`link_id` text NOT NULL,
	`item_id` text NOT NULL,
	`op` text DEFAULT 'update' NOT NULL,
	`targets` text DEFAULT '[]' NOT NULL,
	`idempotency_key` text NOT NULL,
	`state` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` text,
	`last_error_code` text,
	FOREIGN KEY (`link_id`) REFERENCES `sync_links`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`item_id`) REFERENCES `sync_items`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sync_outbox_item` ON `sync_outbox` (`item_id`);--> statement-breakpoint
CREATE INDEX `sync_outbox_link_state` ON `sync_outbox` (`link_id`,`state`);--> statement-breakpoint
CREATE TABLE `sync_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`source_id` text NOT NULL,
	`link_id` text,
	`kind` text NOT NULL,
	`status` text DEFAULT 'running' NOT NULL,
	`started_at` text NOT NULL,
	`finished_at` text,
	`counts` text DEFAULT '{}' NOT NULL,
	`error_code` text,
	FOREIGN KEY (`source_id`) REFERENCES `sync_sources`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`link_id`) REFERENCES `sync_links`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `sync_runs_link_started` ON `sync_runs` (`link_id`,`started_at`);--> statement-breakpoint
CREATE INDEX `sync_runs_source_started` ON `sync_runs` (`source_id`,`started_at`);--> statement-breakpoint
CREATE INDEX `sync_runs_started` ON `sync_runs` (`started_at`);--> statement-breakpoint
CREATE TABLE `sync_sources` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`connector` text NOT NULL,
	`name` text NOT NULL,
	`config` text DEFAULT '{}' NOT NULL,
	`connection_id` text,
	`schedule` text,
	`new_boards` text DEFAULT 'propose' NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`last_run_at` text,
	`next_run_at` text,
	`last_error_code` text,
	`discovery_cursor` text,
	FOREIGN KEY (`connection_id`) REFERENCES `connections`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `sync_sources_due` ON `sync_sources` (`status`,`next_run_at`);--> statement-breakpoint
CREATE INDEX `sync_sources_connection` ON `sync_sources` (`connection_id`);--> statement-breakpoint
ALTER TABLE `runs` ADD `epoch` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `runs` ADD `not_before` text;--> statement-breakpoint
CREATE INDEX `runs_queue` ON `runs` (`created_at`,`id`,`not_before`,`card_id`) WHERE "runs"."status" = 'queued';--> statement-breakpoint
ALTER TABLE `sessions` ADD `last_used_at` text;--> statement-breakpoint
ALTER TABLE `sessions` ADD `device` text;--> statement-breakpoint
ALTER TABLE `sessions` ADD `ip_prefix` text;--> statement-breakpoint
ALTER TABLE `users` ADD `must_change_password` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `users` ADD `deleted_at` text;--> statement-breakpoint
CREATE INDEX `audit_log_actor_action` ON `audit_log` (`actor`,`action`);--> statement-breakpoint
CREATE INDEX `card_events_created` ON `card_events` (`created_at`);