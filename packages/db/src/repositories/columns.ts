import { asc, eq } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { columns } from '../schema/columns.ts';
import { crud } from './crud.ts';

export function columnRepository(db: Db) {
  const base = crud(db, columns);
  return {
    ...base,
    listByProject: (projectId: string) =>
      base.list(eq(columns.project_id, projectId), asc(columns.sort)),
  };
}
