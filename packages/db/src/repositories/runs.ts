import { budgetHolds } from '../schema/costs.ts';
import { cards } from '../schema/cards.ts';
import { getTableColumns, desc, sql, and, asc, eq, gte, inArray } from 'drizzle-orm';
import type { RunStatus } from '@werkbank/shared';
import type { Db } from '../database.ts';
import { runs } from '../schema/runs.ts';
import { crud } from './crud.ts';

export function runRepository(db: Db) {
  const base = crud(db, runs);
  return {
    ...base,
    page(
      projects: string[],
      filter: { statuses: RunStatus[]; cardId?: string; limit: number; offset: number },
    ) {
      return db
        .select({
          run: { ...getTableColumns(runs), prompt: sql<string>`''` },
          card: {
            id: cards.id,
            project_id: cards.project_id,
            title: cards.title,
            number: cards.number,
          },
        })
        .from(runs)
        .innerJoin(cards, eq(cards.id, runs.card_id))
        .where(
          and(
            inArray(cards.project_id, projects),
            filter.cardId ? eq(runs.card_id, filter.cardId) : undefined,
            filter.statuses.length ? inArray(runs.status, filter.statuses) : undefined,
          ),
        )
        .orderBy(desc(runs.id))
        .limit(filter.limit)
        .offset(filter.offset)
        .all();
    },
    // Include all attempts of cards whose latest completion falls in the window.
    // Avoid loading prompts, results or provider credentials for cost reporting.
    modelEvidence(project: string, since: string) {
      return db
        .select({
          card_id: runs.card_id,
          run_id: runs.id,
          attempt: runs.attempt,
          kind: cards.kind,
          labels: cards.labels,
          executor: runs.executor,
          model: runs.model,
          created: runs.created_at,
          start: runs.started_at,
          end: runs.finished_at,
          status: runs.status,
          usage: runs.usage,
          settlement: budgetHolds.state,
          settledMicros: budgetHolds.charged_micros,
          acceptedAt: sql<
            string | null
          >`(SELECT max(e.created_at) FROM card_events e WHERE e.card_id=${runs.card_id} AND e.type='accepted')`,
        })
        .from(runs)
        .innerJoin(cards, eq(cards.id, runs.card_id))
        .leftJoin(budgetHolds, eq(budgetHolds.attempt_id, runs.id))
        .where(
          and(
            eq(cards.project_id, project),
            sql`exists(select 1 from runs r where r.card_id=${runs.card_id} and r.finished_at >= ${since})`,
          ),
        )
        .orderBy(asc(runs.card_id), asc(runs.attempt))
        .all();
    },
    latestByProject(project: string, offset: number, limit: number) {
      return db
        .select({
          id: runs.id,
          card_id: runs.card_id,
          status: runs.status,
          executor: runs.executor,
          model: runs.model,
          started_at: runs.started_at,
          finished_at: runs.finished_at,
        })
        .from(runs)
        .innerJoin(cards, eq(cards.id, runs.card_id))
        .where(
          and(
            eq(cards.project_id, project),
            eq(cards.archived, false),
            sql`${runs.id}=(select id from runs latest where latest.card_id=${cards.id} order by attempt desc limit 1)`,
          ),
        )
        .orderBy(asc(cards.id))
        .limit(limit)
        .offset(offset)
        .all();
    },
    listByCard: (cardId: string) => base.list(eq(runs.card_id, cardId), asc(runs.attempt)),
    listByStatus: (statuses: readonly RunStatus[]) =>
      base.list(inArray(runs.status, [...statuses]), asc(runs.id)),
    /** Runs that were started at or after `since` (ISO timestamp). */
    listStartedSince: (since: string) => base.list(and(gte(runs.started_at, since))),
  };
}
