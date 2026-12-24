import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { runMessages } from '../schema/run-messages.ts';
import { runs } from '../schema/runs.ts';
import { crud } from './crud.ts';

export function runMessageRepository(db: Db) {
  const base = crud(db, runMessages);
  /** Hints belong to a run, but wait and are shown for its whole card. */
  const ofCard = (cardId: string) =>
    inArray(
      runMessages.run_id,
      db.select({ id: runs.id }).from(runs).where(eq(runs.card_id, cardId)),
    );
  // Insertion order: the wall clock can step backwards (WSL2 time sync).
  const inOrder = sql`rowid`;
  return {
    ...base,
    /** Oldest first. */
    pendingByCard: (cardId: string) =>
      base.list(and(ofCard(cardId), eq(runMessages.state, 'pending')), inOrder),
    /** The newest `limit` hints of a card, oldest first. */
    listByCard: (cardId: string, limit: number) =>
      db
        .select()
        .from(runMessages)
        .where(ofCard(cardId))
        .orderBy(sql`rowid desc`)
        .limit(limit)
        .all()
        .reverse(),
    /** The same hint sent twice to the same run: a repeated submit, not a second hint. */
    findRepeat: (
      runId: string,
      author: (typeof runMessages.$inferSelect)['author'],
      body: string,
    ) =>
      base.findOne(
        and(
          eq(runMessages.run_id, runId),
          eq(runMessages.author, author),
          eq(runMessages.body, body),
          sql`${runMessages.state} <> 'withdrawn'`,
        ),
      ),
    holdPending(cardId: string, reason: string): void {
      db.update(runMessages)
        .set({ reason })
        .where(and(ofCard(cardId), eq(runMessages.state, 'pending')))
        .run();
    },
  };
}
