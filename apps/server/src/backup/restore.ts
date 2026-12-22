/**
 * Replaces the data with the content of a backup (D-78). The server must be stopped. Nothing is
 * deleted: the previous data moves to `<data>/before-restore-<time>/`.
 */
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { join } from 'node:path';
import { createRepositories, openDatabase } from '@werkbank/db';
import { isDatabaseInUse } from '@werkbank/db/backup';
import { parseKey, readKeyFile, type MasterKey } from '../vault/keys.ts';
import { unseal } from '../vault/vault.ts';
import { DATA_FOLDERS, DATABASE_FILE, KEY_FILE, readManifest, timestamp } from './files.ts';

/** Whether the key the server will use after the restore opens the restored secrets. */
export type KeyStatus = 'no_secrets' | 'ok' | 'missing' | 'wrong';

export interface RestoreOptions {
  source: string;
  dataDir: string;
  /** `WERKBANK_MASTER_KEY`; if set, no key file is restored. */
  envKey: string | null;
  requireKey?: boolean;
  /** Read an external key only for a throwaway verification restore. */
  verificationKeyFile?: string;
  now?: Date;
}

export interface RestoreResult {
  keyStatus: KeyStatus;
  secretCount: number;
  keyRestored: boolean;
  /** Where the previous data is now; `null` if there was none. */
  previous: string | null;
}

export function restoreBackup({
  source,
  dataDir,
  envKey,
  requireKey = false,
  verificationKeyFile,
  now = new Date(),
}: RestoreOptions): RestoreResult {
  readManifest(source);
  const database = join(dataDir, DATABASE_FILE);
  if (existsSync(database) && isDatabaseInUse(database)) {
    throw new Error('Die Datenbank ist in Benutzung. Zuerst den Server stoppen.');
  }

  // Prepare and check everything next to the data, then swap with renames.
  mkdirSync(dataDir, { recursive: true });
  const staging = join(dataDir, `restore-staging-${timestamp(now)}`);
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { mode: 0o700 });
  try {
    copyFileSync(join(source, DATABASE_FILE), join(staging, DATABASE_FILE));
    chmodSync(join(staging, DATABASE_FILE), 0o600);
    for (const folder of DATA_FOLDERS) {
      const from = join(source, folder);
      if (existsSync(from)) {
        cpSync(from, join(staging, folder), { recursive: true, verbatimSymlinks: true });
      }
    }
    const keyRestored = envKey === null && existsSync(join(source, KEY_FILE));
    if (keyRestored) {
      copyFileSync(join(source, KEY_FILE), join(staging, KEY_FILE));
      chmodSync(join(staging, KEY_FILE), 0o600);
    }

    const keyFile = verificationKeyFile ?? join(keyRestored ? staging : dataDir, KEY_FILE);
    const { keyStatus, secretCount } = checkDatabase(
      join(staging, DATABASE_FILE),
      source,
      envKey,
      keyFile,
    );

    if (requireKey && (keyStatus === 'wrong' || keyStatus === 'missing'))
      throw new Error('Der passende Tresorschlüssel fehlt. Nichts geändert.');
    const replaced = [
      DATABASE_FILE,
      `${DATABASE_FILE}-wal`,
      `${DATABASE_FILE}-shm`,
      ...DATA_FOLDERS,
      ...(keyRestored ? [KEY_FILE] : []),
    ].filter((entry) => existsSync(join(dataDir, entry)));
    let previous: string | null = null;
    if (replaced.length > 0) {
      const base = join(dataDir, `before-restore-${timestamp(now)}`);
      previous = base;
      for (let i = 2; existsSync(previous); i++) previous = `${base}-${i}`;
      mkdirSync(previous, { mode: 0o700 });
    }
    const moved: string[] = [];
    const installed: string[] = [];
    try {
      for (const entry of replaced) {
        renameSync(join(dataDir, entry), join(previous!, entry));
        moved.push(entry);
      }
      for (const entry of readdirSync(staging)) {
        renameSync(join(staging, entry), join(dataDir, entry));
        installed.push(entry);
      }
    } catch (error) {
      for (const entry of installed.reverse())
        renameSync(join(dataDir, entry), join(staging, entry));
      for (const entry of moved.reverse()) renameSync(join(previous!, entry), join(dataDir, entry));
      throw error;
    }
    return { keyStatus, secretCount, keyRestored, previous };
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

/** Fails for a damaged database; otherwise migrates it and checks the key against every secret. */
function checkDatabase(file: string, source: string, envKey: string | null, keyFile: string) {
  let db;
  try {
    db = openDatabase(file);
    if (db.$client.pragma('integrity_check', { simple: true }) !== 'ok') {
      throw new Error('integrity_check');
    }
  } catch (error) {
    db?.$client.close();
    throw new Error(`Die Datenbank in ${source} ist beschädigt. Nichts geändert.`, {
      cause: error,
    });
  }
  try {
    const repos = createRepositories(db);
    const secrets = repos.secrets.list();
    let keyStatus: KeyStatus = 'no_secrets';
    if (secrets.length > 0) {
      let keys: MasterKey[] = [];
      if (envKey !== null) keys = [parseKey(envKey, 'WERKBANK_MASTER_KEY')];
      else if (existsSync(keyFile)) keys = readKeyFile(keyFile);
      const opens = secrets.every((secret) =>
        keys.some(({ key }) => {
          try {
            unseal(secret, key);
            return true;
          } catch {
            return false;
          }
        }),
      );
      keyStatus = keys.length === 0 ? 'missing' : opens ? 'ok' : 'wrong';
    }
    repos.auditLog.create({ actor: 'system', action: 'backup.restored', details: {} });
    return { keyStatus, secretCount: secrets.length };
  } finally {
    db.$client.close();
  }
}
