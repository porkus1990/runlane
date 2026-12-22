import { cardComments } from '../schema/card-comments.ts';
import { sql, and, asc, count, desc, eq, inArray, like, type SQL } from 'drizzle-orm';
import type { CardKind, CardPriority, ColumnRole } from '@werkbank/shared';
import { generateKeyBetween } from 'fractional-indexing';
import type { Db } from '../database.ts';
import { cards } from '../schema/cards.ts';
import { runs } from '../schema/runs.ts';
import { cardEvents } from '../schema/card-events.ts';
import { columns } from '../schema/columns.ts';
import { projects } from '../schema/projects.ts';
import { crud } from './crud.ts';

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

export function cardRepository(db: Db) {
  const base = crud(db, cards);
  return {
    ...base,
    /** Narrow projection. Never read every prompt, log or card body just to render the inbox. */
    workspace(projectIds: string[], page?: { offset: number; limit: number }) {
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
          accepted: sql<number>`coalesce((select type='accepted' from ${cardEvents} where card_id=${cards.id} and type in ('accepted','moved','run_queued') order by rowid desc limit 1),0)`,
          runner: sql<
            string | null
          >`json_extract(${cards.agent_config}, '$.runner_selector.runner_id')`,
          question: sql<
            string | null
          >`(select case when kind='question' then substr(body,1,160) end from ${cardComments} where card_id=${cards.id} and kind in ('question','answer') order by rowid desc limit 1)`,
          summary: sql<
            string | null
          >`(select substr(json_extract(result,'$.summary'),1,160) from ${runs} where card_id=${cards.id} order by attempt desc limit 1)`,
          has_body: sql<number>`length(trim(${cards.body})) > 0`,
          status: sql<
            typeof runs.$inferSelect.status | null
          >`(select status from ${runs} where card_id = ${cards.id} order by attempt desc limit 1)`,
          // A subsequent run or explicit column change supersedes a refused start.
          lastAction: sql<
            string | null
          >`(select type from ${cardEvents} where card_id = ${cards.id} and type in ('start_blocked','run_queued','moved','archived') order by rowid desc limit 1)`,
        })
        .from(cards)
        .innerJoin(columns, eq(cards.column_id, columns.id))
        .where(and(eq(cards.archived, false), inArray(cards.project_id, projectIds)))
        .orderBy(desc(cards.updated_at), desc(cards.id))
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
          depends_on: cards.depends_on,
          schedule: sql<number>`${cards.schedule} is not null`,
          pr: sql<{
            number: number;
            checks: string;
          } | null>`case when ${cards.pr} is not null then json_object('number',json_extract(${cards.pr},'$.number'),'checks',json_extract(${cards.pr},'$.checks')) end`.mapWith(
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
        const project = tx.select().from(projects).where(eq(projects.id, values.project_id)).get();
        if (!project) throw new Error(`Unknown project ${values.project_id}`);
        const number = project.next_card_number;
        tx.update(projects)
          .set({ next_card_number: number + 1 })
          .where(eq(projects.id, project.id))
          .run();
        const last = tx
          .select({ sort: cards.sort })
          .from(cards)
          .where(eq(cards.column_id, values.column_id))
          .orderBy(desc(cards.sort))
          .limit(1)
          .get();
        const sort = values.sort ?? generateKeyBetween(last?.sort ?? null, null);
        return tx
          .insert(cards)
          .values({ ...values, number, sort })
          .returning()
          .get();
      });
    },
    listByProject: (projectId: string, { archived = false } = {}) =>
      base.list(
        and(eq(cards.project_id, projectId), eq(cards.archived, archived)),
        asc(cards.sort),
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
