CREATE TABLE `budget_holds` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`project_id` text NOT NULL,
	`run_id` text NOT NULL,
	`attempt_id` text NOT NULL,
	`price_version_id` text NOT NULL,
	`ceiling_micros` integer NOT NULL,
	`charged_micros` integer DEFAULT 0 NOT NULL,
	`state` text NOT NULL,
	`expires_at` text NOT NULL,
	FOREIGN KEY (`price_version_id`) REFERENCES `price_versions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `holds_attempt` ON `budget_holds` (`attempt_id`);--> statement-breakpoint
CREATE INDEX `holds_project` ON `budget_holds` (`project_id`,`id`);--> statement-breakpoint
CREATE INDEX `holds_state_expiry` ON `budget_holds` (`state`,`expires_at`);--> statement-breakpoint
CREATE TABLE `cost_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`hold_id` text NOT NULL,
	`event_id` text NOT NULL,
	`kind` text NOT NULL,
	`amount_micros` integer NOT NULL,
	`total_micros` integer NOT NULL,
	`occurred_at` text NOT NULL,
	FOREIGN KEY (`hold_id`) REFERENCES `budget_holds`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `cost_entries_event` ON `cost_entries` (`hold_id`,`event_id`);--> statement-breakpoint
CREATE INDEX `cost_entries_occurred` ON `cost_entries` (`occurred_at`);--> statement-breakpoint
CREATE TABLE `cost_incidents` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`provider` text NOT NULL,
	`hold_id` text NOT NULL,
	`event_id` text NOT NULL,
	`kind` text NOT NULL,
	FOREIGN KEY (`hold_id`) REFERENCES `budget_holds`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `cost_incidents_provider` ON `cost_incidents` (`provider`);--> statement-breakpoint
CREATE UNIQUE INDEX `cost_incidents_event` ON `cost_incidents` (`hold_id`,`event_id`,`kind`);--> statement-breakpoint
CREATE TABLE `price_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`provider` text NOT NULL,
	`model` text NOT NULL,
	`units_per_rate` integer NOT NULL,
	`input_rate_micros` integer NOT NULL,
	`output_rate_micros` integer NOT NULL,
	`tool_rate_micros` integer NOT NULL,
	`minimum_micros` integer NOT NULL,
	`valid_from` text NOT NULL,
	`valid_until` text,
	`currency` text NOT NULL,
	`source_price` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `prices_provider_model_validity` ON `price_versions` (`provider`,`model`,`valid_from`);