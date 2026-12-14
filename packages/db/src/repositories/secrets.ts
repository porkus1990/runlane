import type { Db } from '../database.ts';
import { secrets } from '../schema/secrets.ts';
import { crud } from './crud.ts';

export function secretRepository(db: Db) {
  return crud(db, secrets);
}
