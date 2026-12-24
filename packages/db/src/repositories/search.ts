/**
 * Full text search (FTS5, trigram tokenizer). The index tables and the triggers that keep them
 * current are created by migrations 0008 and 0009 (comments); `search_docs` maps the text rows to stable integer ids
 * (the implicit rowids of the source tables may change on `VACUUM`).
 */
import { sql, type SQL } from 'drizzle-orm';
import { MAX_SEARCH_LENGTH } from './like.ts';

/**
 * The needle as an FTS5 phrase, which matches it as a substring. `null` below three characters:
 * trigrams cannot find those, the caller then falls back to `LIKE`.
 */
export function ftsPhrase(needle: string): string | null {
  const text = needle.slice(0, MAX_SEARCH_LENGTH);
  if ([...text].length < 3) return null;
  return '"' + text.replaceAll('"', '""') + '"';
}

/** Ids of the cards whose title, text, acceptance criteria or a comment contain the phrase. */
export const cardTextMatches = (phrase: string): SQL => sql`(
  SELECT d.owner_id FROM search_docs d WHERE d.docid IN (
    SELECT rowid FROM search_cards_fts WHERE search_cards_fts MATCH ${phrase}
    UNION ALL
    SELECT rowid FROM search_comments_fts WHERE search_comments_fts MATCH ${phrase}
  )
)`;

/** Ids of the runs whose summary or a message contains the phrase. */
export const runTextMatches = (phrase: string): SQL => sql`(
  SELECT d.owner_id FROM search_docs d WHERE d.docid IN (
    SELECT rowid FROM search_runs_fts WHERE search_runs_fts MATCH ${phrase}
  )
)`;
