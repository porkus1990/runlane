/** Creates one backup (D-75, D-76). Works while the server is running. */
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { databasePathIn, type DatabaseHandle } from '@runlane/db';
import { readSchemaVersion, snapshotDatabase } from '@runlane/db/backup';
import {
  BACKUP_FORMAT,
  DATA_FOLDERS,
  DATABASE_FILE,
  KEY_FILE,
  MANIFEST_FILE,
  timestamp,
  type BackupEntry,
  type BackupKind,
  type Manifest,
} from './files.ts';

export interface CreateBackupOptions {
  dataDir: string;
  backupDir: string;
  kind: BackupKind;
  /** Also copy `<data>/master.key`. Off by default: key and data belong in different places. */
  withKey?: boolean;
  /** The server passes its open database; the CLI reads the file. */
  client?: DatabaseHandle['$client'];
  now?: Date;
}

export async function createBackup({
  dataDir,
  backupDir,
  kind,
  withKey = false,
  client,
  now = new Date(),
}: CreateBackupOptions): Promise<BackupEntry> {
  const database = databasePathIn(dataDir);
  if (!client && !existsSync(database)) {
    throw new Error(`Keine Datenbank gefunden: ${database}`);
  }
  const keyFile = join(dataDir, KEY_FILE);
  if (withKey && !existsSync(keyFile)) {
    throw new Error(`--with-key: ${keyFile} ist nicht vorhanden.`);
  }

  // The database holds password and session hashes: only the owner may read the backup.
  mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  const base = `${kind}-${timestamp(now)}`;
  let name = base;
  for (let i = 2; existsSync(join(backupDir, name)); i++) name = `${base}-${i}`;
  const path = join(backupDir, name);
  const partial = `${path}.partial`;
  rmSync(partial, { recursive: true, force: true });
  mkdirSync(partial, { mode: 0o700 });

  try {
    // Database first: every file it refers to already exists when the folders are copied.
    await snapshotDatabase(client ?? database, join(partial, DATABASE_FILE));
    chmodSync(join(partial, DATABASE_FILE), 0o600);
    const folders: string[] = [];
    for (const folder of DATA_FOLDERS) {
      const source = join(dataDir, folder);
      if (!existsSync(source)) continue;
      cpSync(source, join(partial, folder), { recursive: true, verbatimSymlinks: true });
      folders.push(folder);
    }
    if (withKey) {
      copyFileSync(keyFile, join(partial, KEY_FILE));
      chmodSync(join(partial, KEY_FILE), 0o600);
    }
    const manifest: Manifest = {
      format: BACKUP_FORMAT,
      created_at: now.toISOString(),
      kind,
      includes_master_key: withKey,
      folders,
      schema_version: readSchemaVersion(join(partial, DATABASE_FILE)),
    };
    writeFileSync(join(partial, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
    renameSync(partial, path); // a backup appears complete or not at all
    return { name, path, manifest };
  } catch (error) {
    rmSync(partial, { recursive: true, force: true });
    throw error;
  }
}
