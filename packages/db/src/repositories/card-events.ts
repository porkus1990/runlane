import { eq, sql } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { cardEvents } from '../schema/card-events.ts';
import { crud } from './crud.ts';

export function cardEventRepository(db: Db) {
  const base = crud(db, cardEvents);
  return {
    ...base,
    /** Oldest first, by insertion order: the wall clock can step backwards (WSL2 time sync). */
    listByCard: (cardId: string) => base.list(eq(cardEvents.card_id, cardId), sql`rowid`),
  };
}
