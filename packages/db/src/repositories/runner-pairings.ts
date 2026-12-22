import { eq, lte } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { runnerPairings } from '../schema/runner-pairings.ts';

type Pairing = typeof runnerPairings.$inferSelect;

export function runnerPairingRepository(db: Db) {
  const { device_hash, code_hash, expires_at } = runnerPairings;
  return {
    create(row: typeof runnerPairings.$inferInsert) {
      return !!db
        .insert(runnerPairings)
        .values(row)
        .onConflictDoNothing()
        .returning({ device_hash })
        .get();
    },
    get(key: string) {
      return db.select().from(runnerPairings).where(eq(device_hash, key)).get();
    },
    byCode(key: string) {
      return db.select().from(runnerPairings).where(eq(code_hash, key)).get();
    },
    update(key: string, fields: Partial<Omit<Pairing, 'device_hash'>>) {
      db.update(runnerPairings).set(fields).where(eq(device_hash, key)).run();
    },
    delete(key: string) {
      db.delete(runnerPairings).where(eq(device_hash, key)).run();
    },
    deleteExpired(now: string) {
      db.delete(runnerPairings).where(lte(expires_at, now)).run();
    },
  };
}
