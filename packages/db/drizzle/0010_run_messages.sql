CREATE TABLE `run_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`run_id` text NOT NULL,
	`author` text NOT NULL,
	`body` text NOT NULL,
	`mode` text NOT NULL,
	`state` text DEFAULT 'pending' NOT NULL,
	`reason` text,
	`used_run_id` text,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`used_run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `run_messages_run_state` ON `run_messages` (`run_id`,`state`);--> statement-breakpoint
CREATE INDEX `run_messages_used_run` ON `run_messages` (`used_run_id`);