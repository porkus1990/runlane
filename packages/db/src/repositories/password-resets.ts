import { and, eq, isNull, lt } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { passwordResets } from '../schema/password-resets.ts';
import { crud } from './crud.ts';

export function passwordResetRepository(db: Db) {
  const base = crud(db, passwordResets);
  return {
    ...base,
    findByHash: (hash: string) => base.findOne(eq(passwordResets.token_hash, hash)),
    /** Marks the link as used; true only for the one caller that wins (atomic, single use). */
    consume(id: string, now: string): boolean {
      return (
        db
          .update(passwordResets)
          .set({ used_at: now })
          .where(and(eq(passwordResets.id, id), isNull(passwordResets.used_at)))
          .returning({ id: passwordResets.id })
          .all().length > 0
      );
    },
    /** Drops all unused links of an account, so a new link replaces older ones. */
    deleteOpenForUser: (userId: string) =>
      db
        .delete(passwordResets)
        .where(and(eq(passwordResets.user_id, userId), isNull(passwordResets.used_at)))
        .run(),
    deleteExpired: (before: string) =>
      db.delete(passwordResets).where(lt(passwordResets.expires_at, before)).run(),
  };
}
