/** Layout of a backup: a folder with the database, the data folders and a manifest (D-75). */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const DATABASE_FILE = 'werkbank.db';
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
  if (!existsSync(file) || !existsSync(join(path, DATABASE_FILE))) {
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
  for (const name of readdirSync(backupDir)) {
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
