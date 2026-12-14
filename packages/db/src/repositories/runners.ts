import { eq } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { runners } from '../schema/runners.ts';
import { crud } from './crud.ts';

export function runnerRepository(db: Db) {
  const base = crud(db, runners);
  return {
    ...base,
    findByName: (name: string) => base.findOne(eq(runners.name, name)),
  };
}
