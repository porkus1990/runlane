import { asc, eq, inArray, lte, sql } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { authPending } from '../schema/auth-pending.ts';

export type AuthPendingPurpose = 'oidc' | 'google';
export interface AuthPendingInput {
  purpose: AuthPendingPurpose;
  key_hash: string;
  ip_hash: string;
  state: string;
  nonce: string | null;
  verifier_sealed: string;
  session_hash: string | null;
  payload: string;
  expires_at: string;
}

export function authPendingRepository(db: Db) {
  return {
    /**
     * Stores one flow. Makes room first: expired rows go, then the oldest rows of the same address
     * (so `perIp` stays free for one more), then the oldest overall (`total`). One address can
     * therefore only displace its own entries.
     */
    insert(row: AuthPendingInput, now: string, limits: { perIp: number; total: number }): void {
      db.transaction((tx) => {
        tx.delete(authPending).where(lte(authPending.expires_at, now)).run();
        // Insertion order (rowid) is the age: it is exact, unlike a millisecond timestamp.
        const oldest = (where: ReturnType<typeof eq> | undefined, excess: number) => {
          if (excess <= 0) return;
          const ids = tx
            .select({ id: authPending.id })
            .from(authPending)
            .where(where)
            .orderBy(asc(sql`rowid`))
            .limit(excess)
            .all()
            .map((r) => r.id);
          if (ids.length) tx.delete(authPending).where(inArray(authPending.id, ids)).run();
        };
        const count = (where?: ReturnType<typeof eq>) =>
          tx
            .select({ n: sql<number>`count(*)` })
            .from(authPending)
            .where(where)
            .get()?.n ?? 0;
        const mine = eq(authPending.ip_hash, row.ip_hash);
        oldest(mine, count(mine) - (limits.perIp - 1));
        oldest(undefined, count() - (limits.total - 1));
        tx.insert(authPending).values(row).run();
      });
    },
    /** Atomically removes and returns the row (one-time use); `undefined` if absent. */
    consume: (purpose: AuthPendingPurpose, keyHash: string) =>
      db
        .delete(authPending)
        .where(sql`${authPending.purpose} = ${purpose} and ${authPending.key_hash} = ${keyHash}`)
        .returning()
        .get(),
    purge: (now: string) => db.delete(authPending).where(lte(authPending.expires_at, now)).run(),
    countByIp: (ipHash: string) =>
      db
        .select({ n: sql<number>`count(*)` })
        .from(authPending)
        .where(eq(authPending.ip_hash, ipHash))
        .get()?.n ?? 0,
  };
}
