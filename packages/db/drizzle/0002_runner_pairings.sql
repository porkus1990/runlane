CREATE TABLE `runner_pairings` (
	`device_hash` text PRIMARY KEY NOT NULL,
	`code_hash` text,
	`name` text NOT NULL,
	`version` text NOT NULL,
	`expires_at` text NOT NULL,
	`project_id` text,
	`approved_by` text,
	`credential_hash` text,
	`token_id` text,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`approved_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`token_id`) REFERENCES `api_tokens`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `runner_pairings_code_hash_unique` ON `runner_pairings` (`code_hash`);--> statement-breakpoint
CREATE INDEX `runner_pairings_expiry` ON `runner_pairings` (`expires_at`);