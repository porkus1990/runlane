import { closeSync, fsyncSync, mkdirSync, openSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import type { AppContext } from '../context.ts';

export interface AuditRow {
  id: string;
  created_at: string;
  actor: string;
  action: string;
  target: string | null;
  details: string;
}

/**
 * Writes one batch of audit rows as JSONL (mode 0600, redacted like `/api/audit-log/export`)
 * and returns the file path. The file is flushed to disk before this returns; any error
 * propagates, so the caller must not delete the rows then.
 */
export function exportAuditBatch(
  ctx: AppContext,
  dir: string,
  rows: AuditRow[],
  now: Date,
): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const path = join(dir, `audit-${stamp}-${rows[0]!.id}.jsonl`);
  const lines = rows.map((row) => {
    let details: unknown = {};
    try {
      details = JSON.parse(row.details);
    } catch {
      // keep an empty object for unreadable details
    }
    return JSON.stringify(ctx.redactor.redactDeep({ ...row, details }));
  });
  const fd = openSync(path, 'wx', 0o600);
  try {
    writeSync(fd, lines.join('\n') + '\n');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  return path;
}
