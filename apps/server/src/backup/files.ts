/** Layout of a backup: a folder with the database, the data folders and a manifest (D-75). */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { DATABASE_FILE, LEGACY_DATABASE_FILE } from '@runlane/db';
export { DATABASE_FILE, LEGACY_DATABASE_FILE };

/** Name of the database file inside a backup folder (backups from before the rename have the old name). */
export function backupDatabaseName(path: string): string | null {
  if (existsSync(join(path, DATABASE_FILE))) return DATABASE_FILE;
  if (existsSync(join(path, LEGACY_DATABASE_FILE))) return LEGACY_DATABASE_FILE;
  return null;
}
export const KEY_FILE = 'master.key';
export const MANIFEST_FILE = 'manifest.json';
/** Folders of the data directory that are part of a backup; `repos` and `worktrees` are not. */
export const DATA_FOLDERS = ['attachments', 'plugins'] as const;

export const BACKUP_FORMAT = 1;

export type BackupKind = 'auto' | 'manual';

export interface Manifest {
  format: number;
  created_at: string;
  kind: BackupKind;
  includes_master_key: boolean;
  folders: string[];
  /** Newest applied migration (journal timestamp) in the database of this backup; absent in older backups. */
  schema_version?: number | null;
}

export interface BackupEntry {
  name: string;
  path: string;
  manifest: Manifest;
}

/** `2026-12-12T14:30:05.123Z` becomes `20261212-143005Z`. */
export const timestamp = (date: Date): string =>
  date
    .toISOString()
    .replace(/\.\d+Z$/, 'Z')
    .replace(/[-:]/g, '')
    .replace('T', '-');

export function readManifest(path: string): Manifest {
  const file = join(path, MANIFEST_FILE);
  if (!existsSync(file) || backupDatabaseName(path) === null) {
    throw new Error(`${path} ist keine Sicherung (${MANIFEST_FILE} oder ${DATABASE_FILE} fehlt).`);
  }
  const manifest = JSON.parse(readFileSync(file, 'utf8')) as Manifest;
  if (manifest.format !== BACKUP_FORMAT) {
    throw new Error(`${path}: unbekanntes Sicherungsformat ${String(manifest.format)}.`);
  }
  return manifest;
}

/** Complete backups in a folder, newest first. Unfinished and foreign entries are ignored. */
export function listBackups(backupDir: string): BackupEntry[] {
  if (!existsSync(backupDir)) return [];
  const entries: BackupEntry[] = [];
  let names: string[];
  try {
    names = readdirSync(backupDir);
  } catch {
    return []; // not a folder (misconfigured target): nothing to list
  }
  for (const name of names) {
    if (!/^(auto|manual)-\d{8}-\d{6}Z(-\d+)?$/.test(name)) continue;
    const path = join(backupDir, name);
    try {
      entries.push({ name, path, manifest: readManifest(path) });
    } catch {
      continue;
    }
  }
  return entries.sort((a, b) => b.manifest.created_at.localeCompare(a.manifest.created_at));
}
