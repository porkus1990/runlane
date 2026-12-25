import { sql, and, asc, desc, eq, gt, max } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { runEvents } from '../schema/run-events.ts';
import { crud } from './crud.ts';

export function runEventRepository(db: Db) {
  const base = crud(db, runEvents);
  return {
    ...base,
    /** Expose a category only while a matching tool is active. Never send tool arguments. */
    activity(runId: string) {
      const last = db
        .select({
          type: runEvents.type,
          tool: sql<string | null>`json_extract(${runEvents.payload}, '$.tool')`,
        })
        .from(runEvents)
        .where(
          and(eq(runEvents.run_id, runId), sql`${runEvents.type} in ('tool_call','tool_result')`),
        )
        .orderBy(desc(runEvents.seq))
        .limit(1)
        .get();
      if (last?.type !== 'tool_call' || !last.tool) return;
      if (/^(apply_patch|edit|write|multiedit|write_file)$/i.test(last.tool)) return 'editing';
      if (/^(test|run_tests|pytest|vitest)$/i.test(last.tool)) return 'tests';
    },
    /** Events of a run after sequence number `after`, in order. */
    listByRun: (runId: string, after = -1) =>
      base.list(and(eq(runEvents.run_id, runId), gt(runEvents.seq, after)), asc(runEvents.seq)),
    findBySeq: (runId: string, seq: number) =>
      base.findOne(and(eq(runEvents.run_id, runId), eq(runEvents.seq, seq))),
    /** Payload of the latest `log` event of level `error`. */
    lastError(runId: string): { message: string; code?: string; params?: unknown } | undefined {
      return db
        .select({ payload: runEvents.payload })
        .from(runEvents)
        .where(
          and(
            eq(runEvents.run_id, runId),
            eq(runEvents.type, 'log'),
            sql`json_extract(${runEvents.payload}, '$.level') = 'error'`,
          ),
        )
        .orderBy(desc(runEvents.seq))
        .limit(1)
        .get()?.payload as { message: string; code?: string; params?: unknown } | undefined;
    },
    /** Whether the run has a `log` event with exactly this message. */
    hasLog(runId: string, message: string): boolean {
      return (
        db
          .select({ id: runEvents.id })
          .from(runEvents)
          .where(
            and(
              eq(runEvents.run_id, runId),
              eq(runEvents.type, 'log'),
              sql`json_extract(${runEvents.payload}, '$.message') = ${message}`,
            ),
          )
          .limit(1)
          .get() !== undefined
      );
    },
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
