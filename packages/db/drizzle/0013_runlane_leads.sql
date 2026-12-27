-- Runlane leads: links on the former default follow the new one (data only, the schema stays).
UPDATE `sync_links` SET `conflict_rule` = 'runlane_leads' WHERE `conflict_rule` = 'manual';
