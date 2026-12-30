CREATE TABLE `automation_policies` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`project_id` text NOT NULL,
	`policy` text NOT NULL,
	`activated_by` text NOT NULL,
	`activated_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `automation_policies_project_id_unique` ON `automation_policies` (`project_id`);--> statement-breakpoint
CREATE TABLE `work_intents` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`project_id` text NOT NULL,
	`card_id` text NOT NULL,
	`root_id` text NOT NULL,
	`owner` text NOT NULL,
	`policy_hash` text NOT NULL,
	`scope_hash` text NOT NULL,
	`origin` text NOT NULL,
	`intent` text NOT NULL,
	`due` text,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`card_id`) REFERENCES `cards`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `work_intents_card_id_unique` ON `work_intents` (`card_id`);--> statement-breakpoint
CREATE INDEX `work_due` ON `work_intents` (`due`,`id`);--> statement-breakpoint
CREATE INDEX `work_project` ON `work_intents` (`project_id`);--> statement-breakpoint
CREATE INDEX `work_root` ON `work_intents` (`root_id`);--> statement-breakpoint
CREATE TABLE `work_operations` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`card_id` text NOT NULL,
	`root_id` text NOT NULL,
	`operation` text NOT NULL,
	`fingerprint` text NOT NULL,
	`reserved` integer DEFAULT 0 NOT NULL,
	`run_id` text,
	`state` text NOT NULL,
	FOREIGN KEY (`card_id`) REFERENCES `cards`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `work_operation_key` ON `work_operations` (`operation`);--> statement-breakpoint
CREATE INDEX `work_spend` ON `work_operations` (`root_id`);--> statement-breakpoint
CREATE INDEX `work_run` ON `work_operations` (`run_id`);