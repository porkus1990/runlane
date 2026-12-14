/** `werkbank secrets rotate`: new key version, every secret re-encrypted in one transaction. */
import { existsSync } from 'node:fs';
import { createRepositories, type DatabaseHandle } from '@werkbank/db';
import {
  generateKey,
  keyFilePath,
  parseKey,
  readKeyFile,
  writeKeyFile,
  type MasterKey,
} from './keys.ts';
import { seal, unseal } from './vault.ts';

export interface RotateOptions {
  db: DatabaseHandle;
  dataDir: string;
  /** `WERKBANK_MASTER_KEY`, the current key in environment mode. */
  envKey: string | null;
  /** `WERKBANK_MASTER_KEY_NEW`, required in environment mode. */
  newEnvKey: string | null;
}

export function rotateSecrets({ db, dataDir, envKey, newEnvKey }: RotateOptions) {
  const repos = createRepositories(db);
  const path = keyFilePath(dataDir);
  if (envKey === null && !existsSync(path)) {
    throw new Error(`Kein Schlüssel gefunden: weder WERKBANK_MASTER_KEY noch ${path}.`);
  }
  const oldKeys = envKey === null ? readKeyFile(path) : [parseKey(envKey, 'WERKBANK_MASTER_KEY')];
  const rows = repos.secrets.list();
  const version = Math.max(...oldKeys.map((k) => k.version), ...rows.map((r) => r.key_version)) + 1;

  let next: MasterKey;
  if (envKey === null) {
    next = { version, key: generateKey() };
    // Both keys are on disk while the database changes, so a crash at any point loses nothing.
    writeKeyFile(path, [...oldKeys, next]);
  } else {
    if (newEnvKey === null) {
      throw new Error(
        'Der Schlüssel kommt aus WERKBANK_MASTER_KEY. Den neuen Schlüssel zusätzlich als ' +
          'WERKBANK_MASTER_KEY_NEW übergeben (z. B. mit „openssl rand -base64 32“ erzeugt).',
      );
    }
    next = { version, key: parseKey(newEnvKey, 'WERKBANK_MASTER_KEY_NEW').key };
  }

  try {
    db.transaction(() => {
      for (const row of rows) {
        const old =
          envKey === null ? oldKeys.find((k) => k.version === row.key_version) : oldKeys[0];
        if (!old) throw new Error(`Kein Schlüssel für Version ${row.key_version}.`);
        repos.secrets.update(row.id, seal(unseal(row, old.key), next));
      }
      repos.auditLog.create({
        actor: 'system',
        action: 'secrets.rotated',
        details: { key_version: version, count: rows.length },
      });
    });
  } catch (error) {
    if (envKey === null) writeKeyFile(path, oldKeys);
    throw new Error(
      `Rotation abgebrochen, nichts geändert: ${error instanceof Error ? error.message : ''}`,
      { cause: error },
    );
  }
  if (envKey === null) writeKeyFile(path, [next]);
  return { version, count: rows.length };
}
