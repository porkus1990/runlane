CREATE TABLE `event_marks` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`key` text NOT NULL,
	`value` text,
	`expires_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `event_marks_key_unique` ON `event_marks` (`key`);--> statement-breakpoint
CREATE INDEX `event_marks_expires` ON `event_marks` (`expires_at`);--> statement-breakpoint
CREATE INDEX `approvals_run` ON `approvals` (`run_id`);--> statement-breakpoint
CREATE INDEX `approvals_card` ON `approvals` (`card_id`);
--> statement-breakpoint
-- Marks of processed events move from `settings` to `event_marks`; they keep protecting (90 and 180 days).
INSERT INTO `event_marks` (`id`, `created_at`, `updated_at`, `key`, `value`, `expires_at`)
SELECT `id`, `created_at`, `updated_at`, `key`, `value`,
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now', CASE WHEN `key` LIKE 'stripe.event.%' THEN '+90 days' ELSE '+180 days' END)
FROM `settings` WHERE `key` LIKE 'stripe.event.%' OR `key` LIKE 'automation.inbox.%';
--> statement-breakpoint
DELETE FROM `settings` WHERE `key` LIKE 'stripe.event.%' OR `key` LIKE 'automation.inbox.%';
--> statement-breakpoint
-- Full text search: `search_docs` gives every indexed row a stable integer id (see repositories/search.ts).
CREATE TABLE `search_docs` (
	`docid` integer PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`ref_id` text NOT NULL,
	`owner_id` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `search_docs_ref` ON `search_docs` (`kind`,`ref_id`);
--> statement-breakpoint
CREATE VIRTUAL TABLE `search_cards_fts` USING fts5(title, body, acceptance, content='', contentless_delete=1, tokenize='trigram');
--> statement-breakpoint
CREATE VIRTUAL TABLE `search_runs_fts` USING fts5(text, content='', contentless_delete=1, tokenize='trigram');
--> statement-breakpoint
CREATE TRIGGER `cards_search_insert` AFTER INSERT ON `cards` BEGIN
  INSERT INTO `search_docs` (`kind`, `ref_id`, `owner_id`) VALUES ('card', new.`id`, new.`id`);
  INSERT INTO `search_cards_fts` (rowid, title, body, acceptance) SELECT `docid`, new.`title`, new.`body`, new.`acceptance` FROM `search_docs` WHERE `kind` = 'card' AND `ref_id` = new.`id`;
END;
--> statement-breakpoint
CREATE TRIGGER `cards_search_update` AFTER UPDATE OF `title`, `body`, `acceptance` ON `cards` BEGIN
  DELETE FROM `search_cards_fts` WHERE rowid IN (SELECT `docid` FROM `search_docs` WHERE `kind` = 'card' AND `ref_id` = old.`id`);
  DELETE FROM `search_docs` WHERE `kind` = 'card' AND `ref_id` = old.`id`;
  INSERT INTO `search_docs` (`kind`, `ref_id`, `owner_id`) VALUES ('card', new.`id`, new.`id`);
  INSERT INTO `search_cards_fts` (rowid, title, body, acceptance) SELECT `docid`, new.`title`, new.`body`, new.`acceptance` FROM `search_docs` WHERE `kind` = 'card' AND `ref_id` = new.`id`;
END;
--> statement-breakpoint
CREATE TRIGGER `cards_search_delete` AFTER DELETE ON `cards` BEGIN
  DELETE FROM `search_cards_fts` WHERE rowid IN (SELECT `docid` FROM `search_docs` WHERE `kind` = 'card' AND `ref_id` = old.`id`);
  DELETE FROM `search_docs` WHERE `kind` = 'card' AND `ref_id` = old.`id`;
END;
--> statement-breakpoint
CREATE TRIGGER `runs_search_insert` AFTER INSERT ON `runs` BEGIN
  INSERT INTO `search_docs` (`kind`, `ref_id`, `owner_id`) VALUES ('run', new.`id`, new.`id`);
  INSERT INTO `search_runs_fts` (rowid, text) SELECT `docid`, coalesce(json_extract(new.`result`, '$.summary'), '') FROM `search_docs` WHERE `kind` = 'run' AND `ref_id` = new.`id`;
END;
--> statement-breakpoint
CREATE TRIGGER `runs_search_update` AFTER UPDATE OF `result` ON `runs` BEGIN
  DELETE FROM `search_runs_fts` WHERE rowid IN (SELECT `docid` FROM `search_docs` WHERE `kind` = 'run' AND `ref_id` = old.`id`);
  DELETE FROM `search_docs` WHERE `kind` = 'run' AND `ref_id` = old.`id`;
  INSERT INTO `search_docs` (`kind`, `ref_id`, `owner_id`) VALUES ('run', new.`id`, new.`id`);
  INSERT INTO `search_runs_fts` (rowid, text) SELECT `docid`, coalesce(json_extract(new.`result`, '$.summary'), '') FROM `search_docs` WHERE `kind` = 'run' AND `ref_id` = new.`id`;
END;
--> statement-breakpoint
CREATE TRIGGER `runs_search_delete` AFTER DELETE ON `runs` BEGIN
  DELETE FROM `search_runs_fts` WHERE rowid IN (SELECT `docid` FROM `search_docs` WHERE `kind` = 'run' AND `ref_id` = old.`id`);
  DELETE FROM `search_docs` WHERE `kind` = 'run' AND `ref_id` = old.`id`;
END;
--> statement-breakpoint
CREATE TRIGGER `run_events_search_insert` AFTER INSERT ON `run_events` WHEN new.`type` = 'message' BEGIN
  INSERT INTO `search_docs` (`kind`, `ref_id`, `owner_id`) VALUES ('message', new.`id`, new.`run_id`);
  INSERT INTO `search_runs_fts` (rowid, text) SELECT `docid`, coalesce(json_extract(new.`payload`, '$.text'), '') FROM `search_docs` WHERE `kind` = 'message' AND `ref_id` = new.`id`;
END;
--> statement-breakpoint
CREATE TRIGGER `run_events_search_update` AFTER UPDATE OF `payload` ON `run_events` WHEN new.`type` = 'message' BEGIN
  DELETE FROM `search_runs_fts` WHERE rowid IN (SELECT `docid` FROM `search_docs` WHERE `kind` = 'message' AND `ref_id` = old.`id`);
  DELETE FROM `search_docs` WHERE `kind` = 'message' AND `ref_id` = old.`id`;
  INSERT INTO `search_docs` (`kind`, `ref_id`, `owner_id`) VALUES ('message', new.`id`, new.`run_id`);
  INSERT INTO `search_runs_fts` (rowid, text) SELECT `docid`, coalesce(json_extract(new.`payload`, '$.text'), '') FROM `search_docs` WHERE `kind` = 'message' AND `ref_id` = new.`id`;
END;
--> statement-breakpoint
CREATE TRIGGER `run_events_search_delete` AFTER DELETE ON `run_events` WHEN old.`type` = 'message' BEGIN
  DELETE FROM `search_runs_fts` WHERE rowid IN (SELECT `docid` FROM `search_docs` WHERE `kind` = 'message' AND `ref_id` = old.`id`);
  DELETE FROM `search_docs` WHERE `kind` = 'message' AND `ref_id` = old.`id`;
END;
--> statement-breakpoint
INSERT INTO `search_docs` (`kind`, `ref_id`, `owner_id`) SELECT 'card', `id`, `id` FROM `cards`;
--> statement-breakpoint
INSERT INTO `search_cards_fts` (rowid, title, body, acceptance) SELECT d.`docid`, t.`title`, t.`body`, t.`acceptance` FROM `search_docs` d JOIN `cards` t ON t.`id` = d.`ref_id` WHERE d.`kind` = 'card';
--> statement-breakpoint
INSERT INTO `search_docs` (`kind`, `ref_id`, `owner_id`) SELECT 'run', `id`, `id` FROM `runs`;
--> statement-breakpoint
INSERT INTO `search_runs_fts` (rowid, text) SELECT d.`docid`, coalesce(json_extract(t.`result`, '$.summary'), '') FROM `search_docs` d JOIN `runs` t ON t.`id` = d.`ref_id` WHERE d.`kind` = 'run';
--> statement-breakpoint
INSERT INTO `search_docs` (`kind`, `ref_id`, `owner_id`) SELECT 'message', `id`, `run_id` FROM `run_events` WHERE `type` = 'message';
--> statement-breakpoint
INSERT INTO `search_runs_fts` (rowid, text) SELECT d.`docid`, coalesce(json_extract(t.`payload`, '$.text'), '') FROM `search_docs` d JOIN `run_events` t ON t.`id` = d.`ref_id` WHERE d.`kind` = 'message';
