import { eq } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { attachments } from '../schema/attachments.ts';
import { crud } from './crud.ts';

export function attachmentRepository(db: Db) {
  const base = crud(db, attachments);
  return {
    ...base,
    listByCard: (cardId: string) => base.list(eq(attachments.card_id, cardId)),
    listByRun: (runId: string) => base.list(eq(attachments.run_id, runId)),
  };
}
