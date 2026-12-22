CREATE TABLE `plan_step_attempts` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`plan_step_id` text NOT NULL,
	`run_id` text NOT NULL,
	`runner_id` text NOT NULL,
	`attempt_no` integer NOT NULL,
	`requested_by` text NOT NULL,
	`accepted_by` text,
	`accepted_at` text,
	FOREIGN KEY (`plan_step_id`) REFERENCES `plan_steps`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`runner_id`) REFERENCES `runners`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE UNIQUE INDEX `plan_step_attempts_run_id_unique` ON `plan_step_attempts` (`run_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `plan_step_attempts_number` ON `plan_step_attempts` (`plan_step_id`,`attempt_no`);