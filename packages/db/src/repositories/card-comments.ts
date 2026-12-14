import { eq, sql } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { cardComments } from '../schema/card-comments.ts';
import { crud } from './crud.ts';

export function cardCommentRepository(db: Db) {
  const base = crud(db, cardComments);
  return {
    ...base,
    /** Oldest first, by insertion order: the wall clock can step backwards (WSL2 time sync). */
    listByCard: (cardId: string) => base.list(eq(cardComments.card_id, cardId), sql`rowid`),
  };
}
