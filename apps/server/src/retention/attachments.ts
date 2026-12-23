/**
 * Orphaned attachments (HD-1): files without a row and rows without a file. There is no upload
 * route yet (HO-9), so this only looks at `<data>/attachments`; paths that point elsewhere are
 * never touched.
 */
import { existsSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import type { AppContext } from '../context.ts';

const MAX_ENTRIES = 200_000;
/** A file this young may belong to an upload that has no row yet. */
const MIN_AGE_MS = 24 * 3_600_000;

export interface AttachmentOrphans {
  /** Absolute paths of files without a row. */
  files: string[];
  /** Ids of rows whose file is gone. */
  rows: string[];
}

const attachmentsDir = (ctx: AppContext) => resolve(ctx.config.dataDir, 'attachments');

const inside = (dir: string, path: string) => {
  const rel = relative(dir, path);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
};

export function findAttachmentOrphans(ctx: AppContext, now: number): AttachmentOrphans {
  const dir = attachmentsDir(ctx);
  const known = new Set<string>();
  const rows: string[] = [];
  for (const row of ctx.repos.attachments.list()) {
    const path = resolve(dir, row.path);
    if (!inside(dir, path)) continue;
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

/** Deletes what `findAttachmentOrphans` found; returns the numbers removed. */
export function removeAttachmentOrphans(
  ctx: AppContext,
  orphans: AttachmentOrphans,
): { files: number; rows: number } {
  let files = 0;
  for (const path of orphans.files) {
    if (!inside(attachmentsDir(ctx), path)) continue;
    unlinkSync(path);
    files++;
  }
  let rows = 0;
  for (const id of orphans.rows) if (ctx.repos.attachments.delete(id)) rows++;
  return { files, rows };
}
