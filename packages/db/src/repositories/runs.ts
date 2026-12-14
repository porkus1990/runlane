import { and, asc, eq, gte, inArray } from 'drizzle-orm';
import type { RunStatus } from '@werkbank/shared';
import type { Db } from '../database.ts';
import { runs } from '../schema/runs.ts';
import { crud } from './crud.ts';

export function runRepository(db: Db) {
  const base = crud(db, runs);
  return {
    ...base,
    listByCard: (cardId: string) => base.list(eq(runs.card_id, cardId), asc(runs.attempt)),
    listByStatus: (statuses: readonly RunStatus[]) =>
      base.list(inArray(runs.status, [...statuses]), asc(runs.id)),
    /** Runs that were started at or after `since` (ISO timestamp). */
    listStartedSince: (since: string) => base.list(and(gte(runs.started_at, since))),
  };
}
