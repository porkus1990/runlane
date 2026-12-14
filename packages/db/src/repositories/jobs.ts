import { and, asc, eq } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { jobs } from '../schema/jobs.ts';
import { crud } from './crud.ts';

export function jobRepository(db: Db) {
  const base = crud(db, jobs);
  return {
    ...base,
    listByType: (type: string) => base.list(eq(jobs.type, type), asc(jobs.run_at), asc(jobs.id)),
    findByRun: (runId: string) => base.findOne(and(eq(jobs.run_id, runId))),
  };
}
