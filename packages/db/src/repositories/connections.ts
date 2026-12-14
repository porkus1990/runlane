import { eq } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { connections } from '../schema/connections.ts';
import { crud } from './crud.ts';

export function connectionRepository(db: Db) {
  const base = crud(db, connections);
  return {
    ...base,
    listByType: (type: string) => base.list(eq(connections.type, type)),
  };
}
