/**
 * Files that belong to a card or a run, below `<data>/attachments`, one per row of `attachments`.
 * The name on disk is the id of the row, never anything a user or an agent chose; the given name
 * is only kept in the row. Backup, retention and erasing a project know this folder.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import type { Attachment } from '@runlane/shared';
import type { AppContext } from '../context.ts';

export const filesDir = (ctx: AppContext) => resolve(ctx.config.dataDir, 'attachments');

/** Absolute path of a stored file; `null` if the row points outside the folder. */
export function storedPath(ctx: AppContext, row: Pick<Attachment, 'path'>): string | null {
  const dir = filesDir(ctx);
  const path = resolve(dir, row.path);
  const rel = relative(dir, path);
  return rel === '' || rel.startsWith('..') || isAbsolute(rel) ? null : path;
}

export interface NewFile {
  card_id?: string;
  run_id?: string;
  filename: string;
  mime_type: string;
  data: Buffer;
}

export function saveFile(ctx: AppContext, file: NewFile): Attachment {
  const dir = filesDir(ctx);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temporary = join(dir, `.upload-${process.pid}-${Math.random().toString(36).slice(2)}`);
  writeFileSync(temporary, file.data, { mode: 0o600, flag: 'wx' });
  let row: Attachment | undefined;
  try {
    row = ctx.repos.attachments.create({
      card_id: file.card_id ?? null,
      run_id: file.run_id ?? null,
      filename: file.filename,
      mime_type: file.mime_type,
      size: file.data.length,
      sha256: createHash('sha256').update(file.data).digest('hex'),
      path: temporary.slice(dir.length + 1),
    });
    renameSync(temporary, join(dir, row.id));
    return ctx.repos.attachments.update(row.id, { path: row.id })!;
  } catch (error) {
    if (row) ctx.repos.attachments.delete(row.id);
    removePath(temporary);
    throw error;
  }
}

/** The content, or `null` if the file is gone. */
export function readStored(ctx: AppContext, row: Pick<Attachment, 'path'>): Buffer | null {
  const path = storedPath(ctx, row);
  if (!path) return null;
  try {
    return readFileSync(path);
  } catch {
    return null;
  }
}

function removePath(path: string): void {
  try {
    unlinkSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

/** Removes the file and its row. */
export function removeStored(ctx: AppContext, row: Pick<Attachment, 'id' | 'path'>): void {
  const path = storedPath(ctx, row);
  if (path) removePath(path);
  ctx.repos.attachments.delete(row.id);
}
