import { eq } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { approvals } from '../schema/approvals.ts';
import { crud } from './crud.ts';

export function approvalRepository(db: Db) {
  const base = crud(db, approvals);
  return {
    ...base,
    listPending: () => base.list(eq(approvals.status, 'pending')),
  };
}
