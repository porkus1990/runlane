import { and, eq, isNull, lt, or } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { loginAttempts } from '../schema/login-attempts.ts';

export type LoginAttemptKind = 'account' | 'ip';

export function loginAttemptRepository(db: Db) {
  const where = (kind: LoginAttemptKind, keyHash: string) =>
    and(eq(loginAttempts.kind, kind), eq(loginAttempts.key_hash, keyHash));
  return {
    find: (kind: LoginAttemptKind, keyHash: string) =>
      db.select().from(loginAttempts).where(where(kind, keyHash)).get(),
    /** Atomic upsert: stores the new state of one counter. */
    save(
      kind: LoginAttemptKind,
      keyHash: string,
      state: { window_start: string; count: number; locked_until: string | null },
    ): void {
      db.insert(loginAttempts)
        .values({ kind, key_hash: keyHash, ...state })
        .onConflictDoUpdate({
          target: [loginAttempts.kind, loginAttempts.key_hash],
          set: { ...state, updated_at: new Date().toISOString() },
        })
        .run();
    },
    clear: (kind: LoginAttemptKind, keyHash: string) =>
      db.delete(loginAttempts).where(where(kind, keyHash)).run(),
    /** Drops counters whose window is over and whose delay has passed. */
    purge: (windowBefore: string, now: string) =>
      db
        .delete(loginAttempts)
        .where(
          and(
            lt(loginAttempts.window_start, windowBefore),
            or(isNull(loginAttempts.locked_until), lt(loginAttempts.locked_until, now)),
          ),
        )
        .run(),
  };
}
