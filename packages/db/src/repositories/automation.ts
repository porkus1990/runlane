import { eq, lte, inArray } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { automationPolicies, mandates, workOperations } from '../schema/automation.ts';
import { crud } from './crud.ts';

export function automationRepository(db: Db) {
  const records = crud(db, mandates);
  const policies = crud(db, automationPolicies);
  const operations = crud(db, workOperations);
  return {
    ...records,
    policies,
    operations,
    byCard: (id: string) => records.findOne(eq(mandates.card_id, id)),
    inProject: (id: string) => records.list(eq(mandates.project_id, id)),
    inProjects: (ids: string[]) => records.list(inArray(mandates.project_id, ids)),
    family: (id: string) => records.list(eq(mandates.root_id, id)),
    operation: (id: string) => operations.findOne(eq(workOperations.operation, id)),
    spending: (id: string) => operations.list(eq(workOperations.root_id, id)),
    due: (now: string, limit: number) =>
      db
        .select()
        .from(mandates)
        .where(lte(mandates.due, now))
        .orderBy(mandates.due, mandates.id)
        .limit(limit)
        .all(),
  };
}
