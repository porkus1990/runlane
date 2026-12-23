import { and, asc, desc, eq, inArray, or, type SQL } from 'drizzle-orm';
import type { ApprovalStatus } from '@runlane/shared';
import type { Db } from '../database.ts';
import { approvals } from '../schema/approvals.ts';
import { cards } from '../schema/cards.ts';
import { projects } from '../schema/projects.ts';
import { runs } from '../schema/runs.ts';
import { crud } from './crud.ts';

/** Conditions of the approval inbox; unset fields do not filter. */
export interface ApprovalFilter {
  status?: ApprovalStatus | undefined;
  card_id?: string | undefined;
  /** Pending ones and expired ones whose run still waits. */
  open?: boolean | undefined;
  /** Projects the caller may see; `null` means all of them, an empty list none. */
  visible_projects: readonly string[] | null;
  limit: number;
}

export function approvalRepository(db: Db) {
  const base = crud(db, approvals);
  return {
    ...base,
    listPending: () => base.list(eq(approvals.status, 'pending')),
    listByRun: (runId: string) => base.list(eq(approvals.run_id, runId), asc(approvals.id)),
    /** Newest first, each with its card, project and run, in one query. */
    page(filter: ApprovalFilter) {
      if (filter.visible_projects && filter.visible_projects.length === 0) return [];
      const where: (SQL | undefined)[] = [
        filter.status ? eq(approvals.status, filter.status) : undefined,
        filter.card_id ? eq(approvals.card_id, filter.card_id) : undefined,
        filter.open
          ? or(
              eq(approvals.status, 'pending'),
              and(eq(approvals.status, 'expired'), eq(runs.status, 'awaiting_approval')),
            )
          : undefined,
        filter.visible_projects
          ? inArray(cards.project_id, [...filter.visible_projects])
          : undefined,
      ];
      return db
        .select({ approval: approvals, card: cards, project: projects, run: runs })
        .from(approvals)
        .innerJoin(cards, eq(cards.id, approvals.card_id))
        .innerJoin(projects, eq(projects.id, cards.project_id))
        .innerJoin(runs, eq(runs.id, approvals.run_id))
        .where(and(...where))
        .orderBy(desc(approvals.id))
        .limit(filter.limit)
        .all();
    },
  };
}
