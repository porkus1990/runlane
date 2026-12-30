import { budgetHolds } from '../schema/costs.ts';
import { and, asc, desc, eq, getTableColumns, gte, inArray, lt, sql, type SQL } from 'drizzle-orm';
import type { RunStatus } from '@runlane/shared';
import type { Db } from '../database.ts';
import { runEvents } from '../schema/run-events.ts';
import { cards } from '../schema/cards.ts';
import { projects } from '../schema/projects.ts';
import { runs } from '../schema/runs.ts';
import { likeAny } from './like.ts';
import { ftsPhrase, runTextMatches } from './search.ts';
import { crud, lookupAll } from './crud.ts';

/** Conditions of a paged run listing; unset fields do not filter. */
export interface RunPageFilter {
  card_id?: string | undefined;
  project_id?: string | undefined;
  status?: readonly RunStatus[] | undefined;
  /** Projects the caller may see; `null` means all of them, an empty list none. */
  visible_projects?: readonly string[] | null | undefined;
  /** Substring of reference, card title, executor, model, status, summary or a message. */
  q?: string | undefined;
  /** Run id of the last row of the previous page (listing is newest first). */
  after_id?: string | undefined;
  limit: number;
}

const { prompt: _prompt, ...summaryColumns } = getTableColumns(runs);

/** The candidate list of the queue (see `queuedCandidates`). */
const candidateQuery = (now: string, perGroup: number, limit: number): SQL => sql`
  WITH load AS (
    SELECT c.project_id AS project_id, count(*) AS n
    FROM runs r JOIN cards c ON c.id = r.card_id
    WHERE r.status IN ('claimed', 'preparing', 'running')
    GROUP BY c.project_id
  )
  SELECT id FROM (
    SELECT r.id AS id, r.created_at AS created_at, c.priority AS priority,
      row_number() OVER (
        PARTITION BY c.project_id, c.priority ORDER BY r.created_at, r.id
      ) + coalesce(l.n, 0) AS turn,
      row_number() OVER (
        PARTITION BY c.project_id, c.priority ORDER BY r.created_at, r.id
      ) AS rn
    FROM runs r INDEXED BY runs_queue JOIN cards c ON c.id = r.card_id LEFT JOIN load l ON l.project_id = c.project_id
    WHERE r.status = 'queued' AND (r.not_before IS NULL OR r.not_before <= ${now})
  )
  WHERE rn <= ${perGroup}
  ORDER BY CASE priority WHEN 'hoch' THEN 0 WHEN 'mittel' THEN 1 ELSE 2 END,
    turn, created_at, id
  LIMIT ${limit}`;

export function runRepository(db: Db) {
  const base = crud(db, runs);
  return {
    ...base,
    /** Offset listing with the card of each run, for the workspace pages. */
    pageWithCards(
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
          exit_reason: runs.exit_reason,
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
    listByCard: lookupAll(db, runs, eq(runs.card_id, sql.placeholder('key')), asc(runs.attempt)),
    listByStatus: (statuses: readonly RunStatus[]) =>
      base.list(inArray(runs.status, [...statuses]), asc(runs.id)),
    /** Runs that were started at or after `since` (ISO timestamp). */
    /**
     * One page of runs with their card, newest first (ULID order). Filters and visibility are
     * applied in SQL. Returns up to `limit` rows plus whether more follow; the prompt is not read.
     */
    page(filter: RunPageFilter) {
      if (filter.visible_projects && filter.visible_projects.length === 0)
        return { rows: [], more: false };
      const where: (SQL | undefined)[] = [
        filter.card_id ? eq(runs.card_id, filter.card_id) : undefined,
        filter.project_id ? eq(cards.project_id, filter.project_id) : undefined,
        filter.status && filter.status.length > 0
          ? inArray(runs.status, [...filter.status])
          : undefined,
        filter.visible_projects
          ? inArray(cards.project_id, [...filter.visible_projects])
          : undefined,
        filter.after_id ? lt(runs.id, filter.after_id) : undefined,
      ];
      if (filter.q) {
        const ref = sql`upper(${projects.slug}) || '-' || ${cards.number}`;
        const phrase = ftsPhrase(filter.q);
        const fields = [
          ref,
          sql`${cards.title}`,
          sql`${runs.executor}`,
          sql`${runs.model}`,
          sql`${runs.status}`,
        ];
        if (phrase) {
          where.push(
            sql`(${likeAny(filter.q, ...fields)} OR ${runs.id} IN ${runTextMatches(phrase)})`,
          );
        } else {
          // Too short for the trigram index: scan summaries and messages.
          const text = sql`json_extract(${runEvents.payload}, '$.text')`;
          where.push(
            sql`(${likeAny(filter.q, ...fields, sql`json_extract(${runs.result}, '$.summary')`)} OR EXISTS (SELECT 1 FROM ${runEvents} WHERE ${runEvents.run_id} = ${runs.id} AND ${runEvents.type} = 'message' AND (${likeAny(filter.q, text)})))`,
          );
        }
      }
      const found = db
        .select({
          run: summaryColumns,
          card: { id: cards.id, number: cards.number, title: cards.title },
          slug: projects.slug,
        })
        .from(runs)
        .innerJoin(cards, eq(cards.id, runs.card_id))
        .innerJoin(projects, eq(projects.id, cards.project_id))
        .where(and(...where))
        .orderBy(desc(runs.id))
        .limit(filter.limit + 1)
        .all();
      return { rows: found.slice(0, filter.limit), more: found.length > filter.limit };
    },
    /**
     * Ids of the queued runs that may be assigned at `now`, in the order of assignment (HL-6):
     * card priority first, then round-robin over the projects (a project's turn is the position of
     * the run in its own queue plus the runs it already has working), then age. At most `perGroup` runs per project and
     * priority and `limit` in total are read, however long the queue is.
     */
    queuedCandidates(now: string, perGroup = 50, limit = 200): string[] {
      return db.all<{ id: string }>(candidateQuery(now, perGroup, limit)).map((row) => row.id);
    },
    /** `EXPLAIN QUERY PLAN` of `queuedCandidates`, to check that the queue index is used. */
    queuedCandidatesPlan(now: string): string[] {
      return db
        .all<{ detail: string }>(sql`EXPLAIN QUERY PLAN ${candidateQuery(now, 50, 200)}`)
        .map((row) => row.detail);
    },
    /**
     * Atomically takes a queued run: only the call that finds the run still `queued` gets it
     * (`undefined` for every other one). The fencing epoch is raised in the same statement.
     */
    claimQueued(id: string, patch: { runner_id: string; session_ref: string | null }) {
      return db
        .update(runs)
        .set({
          status: 'claimed',
          runner_id: patch.runner_id,
          session_ref: patch.session_ref,
          epoch: sql`${runs.epoch} + 1`,
          updated_at: new Date().toISOString(),
        })
        .where(and(eq(runs.id, id), eq(runs.status, 'queued')))
        .returning()
        .get();
    },
    listStartedSince: (since: string) => base.list(and(gte(runs.started_at, since))),
  };
}
