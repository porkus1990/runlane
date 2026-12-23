import { eq, sql } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { eventMarks } from '../schema/event-marks.ts';
import { crud } from './crud.ts';

const DAY_MS = 86_400_000;

export function eventMarkRepository(db: Db) {
  const base = crud(db, eventMarks);
  return {
    ...base,
    /** An expired mark still counts until it is removed: the protection errs on the safe side. */
    findByKey: (key: string) => base.findOne(eq(eventMarks.key, key)),
    /** Fails on a key that already exists, so two handlers cannot both claim an event. */
    add(key: string, value: unknown, days: number) {
      return base.create({
        key,
        value,
        expires_at: new Date(Date.now() + days * DAY_MS).toISOString(),
      });
    },
    countExpired: (now: string): number =>
      db.get<{ n: number }>(sql`SELECT count(*) AS n FROM event_marks WHERE expires_at < ${now}`)
        ?.n ?? 0,
    deleteExpired(now: string, limit: number): number {
      const result = db.run(
        sql`DELETE FROM event_marks WHERE rowid IN (SELECT rowid FROM event_marks WHERE expires_at < ${now} LIMIT ${limit})`,
      ) as { changes: number };
      return result.changes;
    },
  };
}
