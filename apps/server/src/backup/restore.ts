/**
 * Replaces the data with the content of a backup (D-78). The server must be stopped. Nothing is
 * deleted: the previous data moves to `<data>/before-restore-<time>/`.
 */
import { fenceRestore } from './recovery.ts';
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
import {
  createRepositories,
  DatabaseTooNewError,
  migrationStatusExpected,
  openDatabase,
} from '@runlane/db';
import { databaseNameIn } from '@runlane/db';
import { effectsSince, isDatabaseInUse } from '@runlane/db/backup';
import { parseKey, readKeyFile, type MasterKey } from '../vault/keys.ts';
import { unseal } from '../vault/vault.ts';
import {
  backupDatabaseName,
  DATA_FOLDERS,
  DATABASE_FILE,
  KEY_FILE,
  readManifest,
  timestamp,
} from './files.ts';

/** Whether the key the server will use after the restore opens the restored secrets. */
export type KeyStatus = 'no_secrets' | 'ok' | 'missing' | 'wrong';

export interface RestoreOptions {
  source: string;
  dataDir: string;
  /** `RUNLANE_MASTER_KEY`; if set, no key file is restored. */
  envKey: string | null;
  requireKey?: boolean;
  /** Read an external key only for a throwaway verification restore. */
  verificationKeyFile?: string;
  /** Accept a backup whose schema is newer than this program. Off by default (HD-3). */
  forceNewer?: boolean;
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
  forceNewer = false,
  now = new Date(),
}: RestoreOptions): RestoreResult {
  const manifest = readManifest(source);
  const expected = migrationStatusExpected();
  if (!forceNewer && manifest.schema_version != null && manifest.schema_version > expected) {
    throw new DatabaseTooNewError(manifest.schema_version, expected, 'backup');
  }
  // An existing database keeps its file name; a fresh folder gets the current one (HR-2).
  const target = existsSync(dataDir) ? databaseNameIn(dataDir) : DATABASE_FILE;
  const database = join(dataDir, target);
  if (existsSync(database) && isDatabaseInUse(database)) {
    throw new Error('Die Datenbank ist in Benutzung. Zuerst den Server stoppen.');
  }

  // Prepare and check everything next to the data, then swap with renames.
  mkdirSync(dataDir, { recursive: true });
  const staging = join(dataDir, `restore-staging-${timestamp(now)}`);
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { mode: 0o700 });
  try {
    copyFileSync(join(source, backupDatabaseName(source)!), join(staging, target));
    chmodSync(join(staging, target), 0o600);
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
    let later: string[] = [];
    if (existsSync(database)) {
      try {
        later = effectsSince(database, manifest.created_at);
      } catch {
        later = ['previous:unreadable'];
      }
    }
    const { keyStatus, secretCount } = checkDatabase(
      join(staging, target),
      source,
      envKey,
      keyFile,
      forceNewer,
      later,
    );

    if (requireKey && (keyStatus === 'wrong' || keyStatus === 'missing'))
      throw new Error('Der passende Tresorschlüssel fehlt. Nichts geändert.');
    const replaced = [
      target,
      `${target}-wal`,
      `${target}-shm`,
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
function checkDatabase(
  file: string,
  source: string,
  envKey: string | null,
  keyFile: string,
  forceNewer: boolean,
  later: string[],
) {
  let db;
  try {
    db = openDatabase(file, { allowNewer: forceNewer });
    if (db.$client.pragma('integrity_check', { simple: true }) !== 'ok') {
      throw new Error('integrity_check');
    }
  } catch (error) {
    db?.$client.close();
    if (error instanceof DatabaseTooNewError) throw error;
    throw new Error(`Die Datenbank in ${source} ist beschädigt. Nichts geändert.`, {
      cause: error,
    });
  }
  try {
    const repos = createRepositories(db);
    fenceRestore(repos, later);
    const secrets = repos.secrets.list();
    let keyStatus: KeyStatus = 'no_secrets';
    if (secrets.length > 0) {
      let keys: MasterKey[] = [];
      if (envKey !== null) keys = [parseKey(envKey, 'RUNLANE_MASTER_KEY')];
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
    // A snapshot can predate an already completed send, merge or deployment.
    // Keep every restored automation project paused until the operator reconciles it.
    const policies = repos.automation.policies.list().filter((row) => row.policy.mode !== 'off');
    if (policies.length) {
      repos.settings.setValue('automation_paused', true);
      for (const row of policies)
        repos.automation.policies.update(row.id, {
          policy: { ...row.policy, version: row.policy.version + 1, paused: true },
          activated_at: new Date(
            Math.max(Date.now(), Date.parse(row.activated_at) + 1),
          ).toISOString(),
        });
    }
    repos.auditLog.create({
      actor: 'system',
      action: 'backup.restored',
      details: { paused_projects: policies.length },
    });
    return { keyStatus, secretCount: secrets.length };
  } finally {
    db.$client.close();
  }
}
