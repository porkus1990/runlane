-- Comments join the full text index (see repositories/search.ts); `owner_id` is the card.
CREATE VIRTUAL TABLE `search_comments_fts` USING fts5(text, content='', contentless_delete=1, tokenize='trigram');
--> statement-breakpoint
CREATE TRIGGER `card_comments_search_insert` AFTER INSERT ON `card_comments` BEGIN
  INSERT INTO `search_docs` (`kind`, `ref_id`, `owner_id`) VALUES ('comment', new.`id`, new.`card_id`);
  INSERT INTO `search_comments_fts` (rowid, text) SELECT `docid`, new.`body` FROM `search_docs` WHERE `kind` = 'comment' AND `ref_id` = new.`id`;
END;
--> statement-breakpoint
CREATE TRIGGER `card_comments_search_update` AFTER UPDATE OF `body`, `card_id` ON `card_comments` BEGIN
  DELETE FROM `search_comments_fts` WHERE rowid IN (SELECT `docid` FROM `search_docs` WHERE `kind` = 'comment' AND `ref_id` = old.`id`);
  DELETE FROM `search_docs` WHERE `kind` = 'comment' AND `ref_id` = old.`id`;
  INSERT INTO `search_docs` (`kind`, `ref_id`, `owner_id`) VALUES ('comment', new.`id`, new.`card_id`);
  INSERT INTO `search_comments_fts` (rowid, text) SELECT `docid`, new.`body` FROM `search_docs` WHERE `kind` = 'comment' AND `ref_id` = new.`id`;
END;
--> statement-breakpoint
CREATE TRIGGER `card_comments_search_delete` AFTER DELETE ON `card_comments` BEGIN
  DELETE FROM `search_comments_fts` WHERE rowid IN (SELECT `docid` FROM `search_docs` WHERE `kind` = 'comment' AND `ref_id` = old.`id`);
  DELETE FROM `search_docs` WHERE `kind` = 'comment' AND `ref_id` = old.`id`;
END;
--> statement-breakpoint
INSERT INTO `search_docs` (`kind`, `ref_id`, `owner_id`) SELECT 'comment', `id`, `card_id` FROM `card_comments`;
--> statement-breakpoint
INSERT INTO `search_comments_fts` (rowid, text) SELECT d.`docid`, c.`body` FROM `search_docs` d JOIN `card_comments` c ON c.`id` = d.`ref_id` WHERE d.`kind` = 'comment';
