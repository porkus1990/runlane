import { and, eq, inArray, like, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { cardEvents } from '../schema/card-events.ts';
import { crud, lookupAll } from './crud.ts';

export function cardEventRepository(db: Db) {
  const ofCard = eq(cardEvents.card_id, sql.placeholder('key'));
  // By insertion order: the wall clock can step backwards (WSL2 time sync).
  const select = (type?: SQL) => lookupAll(db, cardEvents, and(ofCard, type), sql`rowid`);
  return {
    ...crud(db, cardEvents),
    /** Oldest first. */
    listByCard: select(),
    /** Where the card came from and where it was put; far fewer than its whole history. */
    placements: select(inArray(cardEvents.type, ['created', 'moved'])),
    /** What agents did outside of the card (`external_*`). */
    externals: select(like(cardEvents.type, 'external%')),
  };
}
