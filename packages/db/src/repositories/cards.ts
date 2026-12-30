import { cardComments } from '../schema/card-comments.ts';
import { alias } from 'drizzle-orm/sqlite-core';
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  like,
  lt,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { CardKind, CardPriority, ColumnRole } from '@runlane/shared';
import { generateKeyBetween } from 'fractional-indexing';
import type { Db } from '../database.ts';
import { cards } from '../schema/cards.ts';
import { runs } from '../schema/runs.ts';
import { cardEvents } from '../schema/card-events.ts';
import { columns } from '../schema/columns.ts';
import { projects } from '../schema/projects.ts';
import { crud } from './crud.ts';
import { likeAny } from './like.ts';
import { cardTextMatches, ftsPhrase } from './search.ts';

export type NewCard = Omit<typeof cards.$inferInsert, 'number' | 'sort'> & { sort?: string };

/** Conditions of a card search; unset fields do not filter. */
export interface CardFilter {
  project_id?: string | undefined;
  column_id?: string | undefined;
  role?: ColumnRole | undefined;
  kind?: CardKind | undefined;
  priority?: CardPriority | undefined;
  /** `user` / `agent` match every assignee of that type, anything else must be equal. */
  assignee?: string | undefined;
  /** `undefined` returns archived and active cards. */
  archived?: boolean | undefined;
}

/** A card search with search text, labels, visibility and a keyset cursor. */
export interface CardPageFilter extends CardFilter {
  /** Cards need all of these labels. */
  labels?: readonly string[] | undefined;
  /** Substring of reference, title or text. */
  q?: string | undefined;
  /** Projects the caller may see; `null` means all of them, an empty list none. */
  visible_projects?: readonly string[] | null | undefined;
  /** Leaves out cards of archived projects. */
  skip_archived_projects?: boolean | undefined;
  /** Last row of the previous page (order is `sort`, then `id`). */
  after?: { sort: string; id: string } | undefined;
  /** Without a limit all matching cards are returned. */
  limit?: number | undefined;
  /** Order by last change, newest first, instead of board order; `after.sort` is then `updated_at`. */
  newest?: boolean | undefined;
}

/** Keyset condition: the rows behind the last one of the previous page, in the order of `page`. */
function afterCursor(
  { sort, id }: { sort: string; id: string },
  newest?: boolean,
): SQL | undefined {
  return newest
    ? or(lt(cards.updated_at, sort), and(eq(cards.updated_at, sort), lt(cards.id, id)))
    : or(gt(cards.sort, sort), and(eq(cards.sort, sort), gt(cards.id, id)));
}

/** Conditions of `page` and `ids`; the query must join `projects`. */
function pageWhere(filter: CardPageFilter): SQL | undefined {
  const phrase = filter.q ? ftsPhrase(filter.q) : null;
  const ref = sql`upper(${projects.slug}) || '-' || ${cards.number}`;
  const text = filter.q
    ? phrase
      ? sql`${likeAny(filter.q, ref)} OR ${cards.id} IN ${cardTextMatches(phrase)}`
      : // Too short for the index: scan, comments included.
        sql`${likeAny(filter.q, ref, sql`${cards.title}`, sql`${cards.body}`, sql`${cards.acceptance}`)}
          OR EXISTS (SELECT 1 FROM ${cardComments} WHERE ${cardComments.card_id} = ${cards.id}
            AND ${likeAny(filter.q, sql`${cardComments.body}`)})`
    : undefined;
  return and(
    filter.project_id ? eq(cards.project_id, filter.project_id) : undefined,
    filter.column_id ? eq(cards.column_id, filter.column_id) : undefined,
    filter.role
      ? sql`${cards.column_id} IN (SELECT id FROM ${columns} WHERE ${columns.role} = ${filter.role})`
      : undefined,
    filter.kind ? eq(cards.kind, filter.kind) : undefined,
    filter.priority ? eq(cards.priority, filter.priority) : undefined,
    filter.assignee === 'user' || filter.assignee === 'agent'
      ? like(cards.assignee, `${filter.assignee}:%`)
      : filter.assignee
        ? eq(cards.assignee, filter.assignee)
        : undefined,
    filter.archived !== undefined ? eq(cards.archived, filter.archived) : undefined,
    filter.visible_projects ? inArray(cards.project_id, [...filter.visible_projects]) : undefined,
    filter.skip_archived_projects ? eq(projects.archived, false) : undefined,
    filter.after ? afterCursor(filter.after, filter.newest) : undefined,
    ...(filter.labels ?? []).map(
      (label) => sql`EXISTS (SELECT 1 FROM json_each(${cards.labels}) WHERE value = ${label})`,
    ),
    text ? sql`(${text})` : undefined,
  );
}

export function cardRepository(db: Db) {
  const base = crud(db, cards);
  // Bind the timestamp for each use so the prepared UPDATE does not freeze updated_at.
  const prepareAllocation = () =>
    db
      .update(projects)
      .set({
        next_card_number: sql`${projects.next_card_number} + 1`,
        updated_at: sql`${sql.placeholder('at')}`,
      })
      .where(eq(projects.id, sql.placeholder('project')))
      .returning({ next: projects.next_card_number })
      .prepare();
  const prepareTail = () =>
    db
      .select({ sort: cards.sort })
      .from(cards)
      .where(eq(cards.column_id, sql.placeholder('column')))
      .orderBy(desc(cards.sort))
      .limit(1)
      .prepare();
  let allocate: ReturnType<typeof prepareAllocation> | undefined;
  let tail: ReturnType<typeof prepareTail> | undefined;
  function appendAfter(column: string) {
    tail ??= prepareTail();
    return generateKeyBetween(tail.get({ column })?.sort ?? null, null);
  }
  return {
    ...base,
    /** Polling the ready queue should not load every card body or run in a project. */
    /** Cards an agent can take in the given columns, without their texts. */
    openIn(projectId: string, columnIds: string[]) {
      return db
        .select({
          id: cards.id,
          column_id: cards.column_id,
          priority: cards.priority,
          sort: cards.sort,
        })
        .from(cards)
        .where(
          and(
            eq(cards.project_id, projectId),
            inArray(cards.column_id, columnIds),
            inArray(cards.kind, ['code', 'action', 'research']),
            eq(cards.archived, false),
            isNull(cards.schedule),
          ),
        )
        .all();
    },
    /** Narrow projection. Never read every prompt, log or card body just to render the inbox. */
    workspace(
      projectIds: string[],
      {
        page,
        counts,
        actionable,
        dueBefore,
      }: {
        page?: { offset: number; limit: number };
        counts?: boolean;
        actionable?: boolean;
        /** With `actionable`: also unfinished cards whose due date lies before this moment. */
        dueBefore?: string | undefined;
      } = {},
    ) {
      if (!projectIds.length) return [];
      const latest = alias(runs, 'workspace_latest');
      // A subsequent run or explicit column change supersedes a refused start.
      const lastAction = sql<
        string | null
      >`(select type from ${cardEvents} where card_id = ${cards.id} and type in ('start_blocked','run_queued','moved','archived') order by rowid desc limit 1)`;
      const gmailPending = sql<number>`exists (
        select 1 from card_events started join runs delivery_run on delivery_run.id = json_extract(started.payload, '$.run_id')
        where started.card_id = ${cards.id} and started.type = 'external_started'
          and json_extract(started.payload, '$.tool') = 'gmail.send'
          and delivery_run.status in ('succeeded','failed','cancelled','timed_out')
          and not exists (
            select 1 from card_events settled where settled.card_id = started.card_id
              and settled.type in ('external_confirmed','external_resolved')
              and json_extract(settled.payload, '$.operation_id') = started.id
          )
      )`;
      // A candidate can still be suppressed by queue and dependency checks in the workspace view.
      const candidate = actionable
        ? or(
            sql`${latest.status} not in ('succeeded', 'cancelled')`,
            inArray(columns.role, ['review', 'waiting', 'blocked']),
            sql`${latest.status} is null and json_extract(${columns.trigger}, '$.on_enter') = 'start_run'`,
            sql`${lastAction} = 'start_blocked'`,
            sql`exists(select 1 from work_intents w where w.card_id = ${cards.id} and w.due is not null)`,
            // Stopped, but still open: up to the owner.
            sql`${columns.role} <> 'done' and exists(select 1 from work_intents w where w.card_id = ${cards.id} and json_extract(w.intent, '$.state') = 'revoked' and json_extract(w.intent, '$.reason') <> 'switched_off')`,
            gmailPending,
            dueBefore
              ? and(sql`${columns.role} <> 'done'`, lt(cards.due_at, dueBefore))
              : undefined,
          )
        : undefined;
      return db
        .select({
          id: cards.id,
          project_id: cards.project_id,
          number: cards.number,
          title: cards.title,
          kind: cards.kind,
          role: columns.role,
          trigger: columns.trigger,
          scheduled: sql<number>`${cards.schedule} is not null`,
          due_at: cards.due_at,
          accepted: counts
            ? sql<number>`0`
            : sql<number>`case when ${columns.role} = 'done' then coalesce((select type='accepted' from ${cardEvents} where card_id=${cards.id} and type in ('accepted','moved','run_queued') order by rowid desc limit 1),0) else 0 end`,
          runner: counts
            ? sql<string | null>`null`
            : sql<
                string | null
              >`json_extract(${cards.agent_config}, '$.runner_selector.runner_id')`,
          question: counts
            ? sql<string | null>`null`
            : sql<
                string | null
              >`case when ${latest.status} = 'needs_input' then (select case when kind='question' then substr(body,1,160) end from ${cardComments} where card_id=${cards.id} and kind in ('question','answer') order by rowid desc limit 1) end`,
          summary: counts
            ? sql<string | null>`null`
            : sql<
                string | null
              >`case when ${columns.role} = 'review' then substr(json_extract(${latest.result},'$.summary'),1,160) end`,
          has_body: sql<number>`length(trim(${cards.body})) > 0`,
          status: latest.status,
          unfinished: sql<number>`${latest.status} = 'failed' and ${latest.exit_reason} = 'not_completed'`,
          missing: counts
            ? sql<string | null>`null`
            : sql<
                string | null
              >`case when ${latest.exit_reason} = 'not_completed' then substr(json_extract(${latest.result},'$.missing'),1,160) end`,
          lastAction,
          gmailPending,
        })
        .from(cards)
        .innerJoin(columns, eq(cards.column_id, columns.id))
        .leftJoin(
          latest,
          sql`${latest.id} = (select id from ${runs} where card_id = ${cards.id} order by attempt desc limit 1)`,
        )
        .where(and(eq(cards.archived, false), inArray(cards.project_id, projectIds), candidate))
        .orderBy(...(counts ? [] : [desc(cards.updated_at), desc(cards.id)]))
        .limit(page?.limit ?? -1)
        .offset(page?.offset ?? 0)
        .all();
    },
    board(project: string, offset: number, limit: number) {
      return db
        .select({
          id: cards.id,
          column_id: cards.column_id,
          number: cards.number,
          title: cards.title,
          kind: cards.kind,
          priority: cards.priority,
          labels: cards.labels,
          assignee: cards.assignee,
          due_at: cards.due_at,
          depends_on: cards.depends_on,
          external_ref: cards.external_ref,
          schedule: sql<number>`${cards.schedule} is not null`,
          pr: sql<{
            number: number;
            checks: string;
            url: string;
            state: string;
          } | null>`case when ${cards.pr} is not null then json_object('number',json_extract(${cards.pr},'$.number'),'checks',json_extract(${cards.pr},'$.checks'),'url',json_extract(${cards.pr},'$.url'),'state',json_extract(${cards.pr},'$.state')) end`.mapWith(
            (v: string) => JSON.parse(v),
          ),
        })
        .from(cards)
        .where(and(eq(cards.project_id, project), eq(cards.archived, false)))
        .orderBy(asc(cards.sort), asc(cards.id))
        .limit(limit)
        .offset(offset)
        .all();
    },
    /** Assigns the next card number of the project; without `sort` the card goes to the column end. */
    create(values: NewCard) {
      return db.transaction((tx) => {
        // The prepared statements use the same SQLite connection as tx. A failed
        // insert rolls the counter back, including inside an import savepoint.
        allocate ??= prepareAllocation();
        const allocated = allocate.get({
          project: values.project_id,
          at: new Date().toISOString(),
        });
        if (!allocated) throw new Error(`Unknown project ${values.project_id}`);
        const number = allocated.next - 1;
        const sort = values.sort ?? appendAfter(values.column_id);
        return tx
          .insert(cards)
          .values({ ...values, number, sort })
          .returning()
          .get();
      });
    },
    /**
     * Cards of a project that the sync created from one board: by the link, or by source and external board (the
     * link may have been removed and created again). Archived ones included, active ones first.
     */
    listSyncRefs(
      projectId: string,
      origin: {
        link_id: string;
        source_id: string;
        external_board_id: string;
        key: string;
        connector: string;
        /** The key of this connector dies with its source: cards of a removed source match without it. */
        loose: boolean;
      },
    ): { id: string; external_id: string }[] {
      return db.all(
        sql`SELECT id, json_extract(external_ref, '$.id') AS external_id FROM cards
            WHERE project_id = ${projectId}
              AND json_extract(external_ref, '$.provider') = 'sync'
              AND (json_extract(external_ref, '$.link_id') = ${origin.link_id}
                OR json_extract(external_ref, '$.origin') = ${origin.key}
                OR (json_extract(external_ref, '$.source_id') = ${origin.source_id}
                  AND json_extract(external_ref, '$.external_board_id') = ${origin.external_board_id})
                -- The source is gone and the key is missing or died with it: connector and board must do.
                OR ((json_extract(external_ref, '$.origin') IS NULL OR ${origin.loose ? 1 : 0} = 1)
                  AND json_extract(external_ref, '$.type') = ${origin.connector}
                  AND json_extract(external_ref, '$.external_board_id') = ${origin.external_board_id}
                  AND NOT EXISTS (SELECT 1 FROM sync_sources s
                    WHERE s.id = json_extract(cards.external_ref, '$.source_id'))))
            ORDER BY archived, created_at, id`,
      ) as { id: string; external_id: string }[];
    },
    /** Cards of the former Cockpit import of one board file (key `<prefix><card id>`), active ones first. */
    listCockpitRefs(projectId: string, prefix: string): { id: string; external_id: string }[] {
      return db.all(
        sql`SELECT id, substr(json_extract(external_ref, '$.id'), ${prefix.length + 1}) AS external_id FROM cards
            WHERE project_id = ${projectId}
              AND json_extract(external_ref, '$.provider') = 'cockpit'
              AND substr(json_extract(external_ref, '$.id'), 1, ${prefix.length}) = ${prefix}
            ORDER BY archived, created_at, id`,
      ) as { id: string; external_id: string }[];
    },
    /** Synchronised cards that have no origin key yet. */
    listSyncRefsWithoutOrigin(): { id: string; source_id: string; external_board_id: string }[] {
      return db.all(
        sql`SELECT id, json_extract(external_ref, '$.source_id') AS source_id,
                   json_extract(external_ref, '$.external_board_id') AS external_board_id
            FROM cards
            WHERE json_extract(external_ref, '$.provider') = 'sync'
              AND json_extract(external_ref, '$.origin') IS NULL
              AND json_extract(external_ref, '$.source_id') IS NOT NULL
              AND json_extract(external_ref, '$.external_board_id') IS NOT NULL`,
      ) as { id: string; source_id: string; external_board_id: string }[];
    },
    /** Bookkeeping only: the card does not count as changed (`updated_at` stays). */
    setSyncOrigin(id: string, origin: string): void {
      db.run(
        sql`UPDATE cards SET external_ref = json_set(external_ref, '$.origin', ${origin}) WHERE id = ${id}`,
      );
    },
    listByProject: (projectId: string, { archived = false } = {}) =>
      base.list(
        and(eq(cards.project_id, projectId), eq(cards.archived, archived)),
        asc(cards.sort),
      ),
    /** Active cards that carry a schedule (the scheduler needs only these, not every card). */
    listScheduled: () =>
      base.list(
        and(eq(cards.archived, false), isNotNull(cards.schedule)),
        asc(cards.sort),
        asc(cards.id),
      ),
    search(filter: CardFilter) {
      const where: SQL[] = [];
      if (filter.project_id) where.push(eq(cards.project_id, filter.project_id));
      if (filter.column_id) where.push(eq(cards.column_id, filter.column_id));
      if (filter.role) {
        const withRole = db
          .select({ id: columns.id })
          .from(columns)
          .where(eq(columns.role, filter.role));
        where.push(inArray(cards.column_id, withRole));
      }
      if (filter.kind) where.push(eq(cards.kind, filter.kind));
      if (filter.priority) where.push(eq(cards.priority, filter.priority));
      if (filter.assignee === 'user' || filter.assignee === 'agent') {
        where.push(like(cards.assignee, `${filter.assignee}:%`));
      } else if (filter.assignee) where.push(eq(cards.assignee, filter.assignee));
      if (filter.archived !== undefined) where.push(eq(cards.archived, filter.archived));
      return base.list(and(...where), asc(cards.sort), asc(cards.id));
    },
    /** Like `search`, plus text, labels, visibility and paging, all in SQL. Rows carry the project slug. */
    page(filter: CardPageFilter) {
      if (filter.visible_projects && filter.visible_projects.length === 0)
        return { rows: [], more: false };
      const query = db
        .select({ card: cards, slug: projects.slug })
        .from(cards)
        .innerJoin(projects, eq(projects.id, cards.project_id))
        .where(pageWhere(filter))
        .orderBy(
          ...(filter.newest
            ? [desc(cards.updated_at), desc(cards.id)]
            : [asc(cards.sort), asc(cards.id)]),
        );
      if (filter.limit === undefined) return { rows: query.all(), more: false };
      const found = query.limit(filter.limit + 1).all();
      return { rows: found.slice(0, filter.limit), more: found.length > filter.limit };
    },
    /** Only the ids of the cards `page` would return without a limit. */
    ids(filter: Omit<CardPageFilter, 'limit' | 'after'>): string[] {
      if (filter.visible_projects && filter.visible_projects.length === 0) return [];
      return db
        .select({ id: cards.id })
        .from(cards)
        .innerJoin(projects, eq(projects.id, cards.project_id))
        .where(pageWhere(filter))
        .orderBy(asc(cards.sort), asc(cards.id))
        .all()
        .map((row) => row.id);
    },
    /**
     * Narrow rows of other cards of one project, for dependency lists: the cards named in `ids`,
     * or with `dependsOn` the cards that depend on that card.
     */
    related(projectId: string, by: { ids: readonly string[] } | { dependsOn: string }) {
      if ('ids' in by && by.ids.length === 0) return [];
      return db
        .select({
          id: cards.id,
          number: cards.number,
          title: cards.title,
          column_id: cards.column_id,
          archived: cards.archived,
          role: columns.role,
        })
        .from(cards)
        .innerJoin(columns, eq(columns.id, cards.column_id))
        .where(
          and(
            eq(cards.project_id, projectId),
            'ids' in by
              ? inArray(cards.id, [...by.ids])
              : sql`EXISTS (SELECT 1 FROM json_each(${cards.depends_on}) WHERE value = ${by.dependsOn})`,
          ),
        )
        .orderBy(asc(cards.sort), asc(cards.id))
        .all();
    },
    /** Ids of the cards of a project that one of `actors` created. */
    createdBy: (projectId: string, actors: readonly string[]) =>
      actors.length === 0
        ? []
        : db
            .select({ id: cards.id })
            .from(cards)
            .innerJoin(cardEvents, eq(cardEvents.card_id, cards.id))
            .where(
              and(
                eq(cards.project_id, projectId),
                eq(cardEvents.type, 'created'),
                inArray(cardEvents.actor, [...actors]),
              ),
            )
            .all()
            .map((row) => row.id),
    findByNumber: (projectId: string, number: number) =>
      base.findOne(and(eq(cards.project_id, projectId), eq(cards.number, number))),
    /** Number of active cards per project and column role. */
    countByRole: () =>
      db
        .select({ project_id: cards.project_id, role: columns.role, count: count() })
        .from(cards)
        .innerJoin(columns, eq(cards.column_id, columns.id))
        .where(eq(cards.archived, false))
        .groupBy(cards.project_id, columns.role)
        .all(),
    listByColumn: (columnId: string) =>
      base.list(and(eq(cards.column_id, columnId), eq(cards.archived, false)), asc(cards.sort)),
  };
}
