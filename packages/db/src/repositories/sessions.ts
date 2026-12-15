import { eq, lt } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { sessions } from '../schema/sessions.ts';
import { crud } from './crud.ts';

export function sessionRepository(db: Db) {
  const base = crud(db, sessions);
  return {
    ...base,
    forUser: (id: string) => base.list(eq(sessions.user_id, id)),
    findByTokenHash: (hash: string) => base.findOne(eq(sessions.token_hash, hash)),
    deleteExpired: (now: string) => db.delete(sessions).where(lt(sessions.expires_at, now)).run(),
  };
}
