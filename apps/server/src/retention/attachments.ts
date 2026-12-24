/**
 * Files of attachments (HD-1): those of deleted runs, and orphans (files without a row, rows
 * without a file). Only `<data>/attachments` is touched; paths that point elsewhere never are.
 */
import { existsSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { AppContext } from '../context.ts';
import { filesDir, storedPath } from '../storage/files.ts';

const MAX_ENTRIES = 200_000;
/** A file this young may belong to an upload that has no row yet. */
const MIN_AGE_MS = 24 * 3_600_000;

export interface AttachmentOrphans {
  /** Absolute paths of files without a row. */
  files: string[];
  /** Ids of rows whose file is gone. */
  rows: string[];
}

export function findAttachmentOrphans(ctx: AppContext, now: number): AttachmentOrphans {
  const dir = filesDir(ctx);
  const known = new Set<string>();
  const rows: string[] = [];
  for (const row of ctx.repos.attachments.list()) {
    const path = storedPath(ctx, row);
    if (!path) continue;
    known.add(path);
    if (!existsSync(path)) rows.push(row.id);
  }
  const files: string[] = [];
  if (existsSync(dir)) {
    let seen = 0;
    for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      if (++seen > MAX_ENTRIES) break;
      const path = join(entry.parentPath, entry.name);
      if (known.has(path)) continue;
      if (now - statSync(path).mtimeMs < MIN_AGE_MS) continue;
      files.push(path);
    }
  }
  return { files, rows };
}

/**
 * Call before runs are deleted; the returned function then removes the files whose rows went with
 * them (the rows cascade, the files do not).
 */
export function watchRunFiles(ctx: AppContext): () => number {
  const before = ctx.repos.attachments.list().filter((row) => row.run_id);
  return () => {
    let removed = 0;
    for (const row of before) {
      const path = storedPath(ctx, row);
      if (!path || !existsSync(path) || ctx.repos.attachments.get(row.id)) continue;
      unlinkSync(path);
      removed++;
    }
    return removed;
  };
}

/** Deletes what `findAttachmentOrphans` found; returns the numbers removed. */
export function removeAttachmentOrphans(
  ctx: AppContext,
  orphans: AttachmentOrphans,
): { files: number; rows: number } {
  let files = 0;
  for (const path of orphans.files) {
    if (!storedPath(ctx, { path })) continue;
    unlinkSync(path);
    files++;
  }
  let rows = 0;
  for (const id of orphans.rows) if (ctx.repos.attachments.delete(id)) rows++;
  return { files, rows };
}
