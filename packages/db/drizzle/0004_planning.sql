CREATE TABLE `plan_edges` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`revision_id` text NOT NULL,
	`predecessor` text NOT NULL,
	`successor` text NOT NULL,
	`position` integer NOT NULL,
	FOREIGN KEY (`revision_id`) REFERENCES `plan_revisions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`revision_id`,`predecessor`) REFERENCES `plan_steps`(`revision_id`,`key`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`revision_id`,`successor`) REFERENCES `plan_steps`(`revision_id`,`key`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `plan_edges_unique` ON `plan_edges` (`revision_id`,`predecessor`,`successor`);--> statement-breakpoint
CREATE TABLE `plan_revisions` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`plan_id` text NOT NULL,
	`revision` integer NOT NULL,
	`draft` text NOT NULL,
	`resolved_refs` text NOT NULL,
	`price_version` text NOT NULL,
	`approval_digest` text,
	`approved_by` text,
	FOREIGN KEY (`plan_id`) REFERENCES `plans`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `plan_revisions_number` ON `plan_revisions` (`plan_id`,`revision`);--> statement-breakpoint
CREATE TABLE `plan_steps` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`revision_id` text NOT NULL,
	`key` text NOT NULL,
	`position` integer NOT NULL,
	`data` text NOT NULL,
	`card_id` text,
	FOREIGN KEY (`revision_id`) REFERENCES `plan_revisions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`card_id`) REFERENCES `cards`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `plan_steps_card_id_unique` ON `plan_steps` (`card_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `plan_steps_key` ON `plan_steps` (`revision_id`,`key`);--> statement-breakpoint
CREATE TABLE `planning_operations` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`project_id` text NOT NULL,
	`actor` text NOT NULL,
	`operation_id` text NOT NULL,
	`payload_digest` text NOT NULL,
	`target_id` text NOT NULL,
	`version` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `planning_operations_key` ON `planning_operations` (`project_id`,`actor`,`operation_id`);--> statement-breakpoint
CREATE TABLE `plans` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`project_id` text NOT NULL,
	`source_card_id` text,
	`current_revision` integer NOT NULL,
	`state` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `plans_project` ON `plans` (`project_id`);--> statement-breakpoint
CREATE TABLE `project_knowledge` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`project_id` text NOT NULL,
	`entry_id` text NOT NULL,
	`version` integer NOT NULL,
	`content` text NOT NULL,
	`status` text NOT NULL,
	`actor` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `project_knowledge_version` ON `project_knowledge` (`project_id`,`entry_id`,`version`);--> statement-breakpoint
CREATE TABLE `run_knowledge` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`run_id` text NOT NULL,
	`refs` text NOT NULL,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `run_knowledge_run_id_unique` ON `run_knowledge` (`run_id`);