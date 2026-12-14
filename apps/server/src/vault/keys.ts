/**
 * Master key handling (PLAN 8.4). The key comes from `WERKBANK_MASTER_KEY` or from
 * `<data>/master.key`, one `<version>:<base64>` line per key. Outside of a rotation the file holds
 * exactly one key. The environment variable holds a single key, whatever the version of a secret.
 */
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

export const KEY_BYTES = 32;

export interface MasterKey {
  version: number;
  key: Buffer;
}

export const generateKey = (): Buffer => randomBytes(KEY_BYTES);

/** Accepts `<base64>` (version 1) and `<version>:<base64>`. Never puts the input into the error. */
export function parseKey(text: string, source: string): MasterKey {
  const match = /^(?:(\d+):)?([A-Za-z0-9+/_-]+={0,2})$/.exec(text.trim());
  const key = match ? Buffer.from(match[2]!, 'base64') : null;
  if (!match || key?.length !== KEY_BYTES) {
    throw new Error(`${source}: erwartet werden ${KEY_BYTES} Byte in base64.`);
  }
  return { version: Number(match[1] ?? 1), key };
}

export const keyFilePath = (dataDir: string): string => join(dataDir, 'master.key');

export function readKeyFile(path: string): MasterKey[] {
  const keys = readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => parseKey(line, path));
  if (keys.length === 0) throw new Error(`${path}: die Datei ist leer.`);
  return keys.sort((a, b) => a.version - b.version);
}

/** Atomic replacement; the file is only readable by its owner. */
export function writeKeyFile(path: string, keys: MasterKey[]): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.tmp`;
  const content = keys.map((k) => `${k.version}:${k.key.toString('base64')}\n`).join('');
  writeFileSync(temporary, content, { mode: 0o600 });
  chmodSync(temporary, 0o600); // `mode` is ignored if the file was left over
  renameSync(temporary, path);
}

export interface KeySource {
  /** `env` cannot be rewritten by the server. */
  kind: 'env' | 'file';
  /** All currently known keys, newest last. */
  keys(): MasterKey[];
}

export interface KeySourceOptions {
  envKey: string | null;
  dataDir: string;
  /** True if the database already holds secrets; then a missing key must not be replaced. */
  hasSecrets: boolean;
  warn(message: string): void;
}

export function openKeySource({ envKey, dataDir, hasSecrets, warn }: KeySourceOptions): KeySource {
  if (envKey !== null) {
    const key = parseKey(envKey, 'WERKBANK_MASTER_KEY');
    return { kind: 'env', keys: () => [key] };
  }
  const path = keyFilePath(dataDir);
  if (!existsSync(path)) {
    if (hasSecrets) {
      throw new Error(
        `Die Datenbank enthält verschlüsselte Geheimnisse, aber weder WERKBANK_MASTER_KEY noch ${path} ` +
          'ist vorhanden. Schlüssel wiederherstellen.',
      );
    }
    writeKeyFile(path, [{ version: 1, key: generateKey() }]);
    warn(
      `Neuer Tresor-Schlüssel erzeugt: ${path}. Jetzt getrennt von den Daten sichern – ohne ihn sind ` +
        'alle gespeicherten Zugänge verloren.',
    );
  } else if ((statSync(path).mode & 0o077) !== 0) {
    chmodSync(path, 0o600);
    warn(`Die Rechte von ${path} waren zu weit offen und wurden auf 600 gesetzt.`);
  }
  readKeyFile(path); // fail at startup, not on first use
  // Read on every use, so that a rotation by the CLI is picked up.
  return { kind: 'file', keys: () => readKeyFile(path) };
}
