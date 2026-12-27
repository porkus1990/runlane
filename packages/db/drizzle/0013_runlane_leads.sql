-- Runlane leads: links on the former default follow the new one (data only, the schema stays).
UPDATE `sync_links` SET `conflict_rule` = 'runlane_leads' WHERE `conflict_rule` = 'manual';
--> statement-breakpoint
UPDATE `sync_links` SET `conflict_rule` = 'runlane_leads' WHERE `conflict_rule` = 'latest_wins' AND `source_id` IN (SELECT `id` FROM `sync_sources` WHERE `connector` = 'git-issues');
--> statement-breakpoint
-- The text of file boards is composed differently now: forget its source base and read every item once more.
UPDATE `sync_items` SET `base_hashes` = json_remove(`base_hashes`, '$."e:text"'), `external_version` = CASE WHEN `external_version` IS NULL THEN NULL ELSE 'x:upgrade' END WHERE `link_id` IN (SELECT l.`id` FROM `sync_links` l JOIN `sync_sources` s ON s.`id` = l.`source_id` WHERE s.`connector` = 'git-files');
--> statement-breakpoint
UPDATE `sync_links` SET `cursor` = NULL, `last_run_at` = NULL WHERE `source_id` IN (SELECT `id` FROM `sync_sources` WHERE `connector` = 'git-files');
