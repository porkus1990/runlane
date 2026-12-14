import { sql, and, asc, eq, gt, max } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { runEvents } from '../schema/run-events.ts';
import { crud } from './crud.ts';

export function runEventRepository(db: Db) {
  const base = crud(db, runEvents);
  return {
    ...base,
    matchingMessages(needle: string) {
      return new Set(
        db
          .selectDistinct({ id: runEvents.run_id })
          .from(runEvents)
          .where(
            and(
              eq(runEvents.type, 'message'),
              sql`instr(lower(json_extract(${runEvents.payload}, '$.text')), lower(${needle})) > 0`,
            ),
          )
          .all()
          .map((row) => row.id),
      );
    },
    /** Events of a run after sequence number `after`, in order. */
    listByRun: (runId: string, after = -1) =>
      base.list(and(eq(runEvents.run_id, runId), gt(runEvents.seq, after)), asc(runEvents.seq)),
    findBySeq: (runId: string, seq: number) =>
      base.findOne(and(eq(runEvents.run_id, runId), eq(runEvents.seq, seq))),
    nextSeq(runId: string): number {
      const row = db
        .select({ seq: max(runEvents.seq) })
        .from(runEvents)
        .where(eq(runEvents.run_id, runId))
        .get();
      return (row?.seq ?? -1) + 1;
    },
  };
}
