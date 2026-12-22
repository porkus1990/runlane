CREATE TABLE `plan_handoffs` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`step_id` text NOT NULL,
	`attempt_id` text,
	`version` integer NOT NULL,
	`released_by` text NOT NULL,
	`revoked_at` text,
	`revoked_by` text,
	`published` integer NOT NULL,
	`evidence` text NOT NULL,
	FOREIGN KEY (`step_id`) REFERENCES `plan_steps`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`attempt_id`) REFERENCES `plan_step_attempts`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `plan_handoffs_version` ON `plan_handoffs` (`step_id`,`version`);--> statement-breakpoint
ALTER TABLE `plan_step_attempts` ADD `handoff_inputs` text;--> statement-breakpoint
ALTER TABLE `plan_step_attempts` ADD `inputs_received_at` text;--> statement-breakpoint
ALTER TABLE `plan_step_attempts` ADD `inputs_used_at` text;