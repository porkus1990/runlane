import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createRepositories, openDatabase, type DatabaseHandle } from '@werkbank/db';
import { createRedactor } from '@werkbank/shared';
import { generateKey, keyFilePath, openKeySource, readKeyFile } from './keys.ts';
import { maskSecret } from './mask.ts';
import { rotateSecrets } from './rotate.ts';
import { createVault } from './vault.ts';

const SECRET = 'a-fake-secret-value';
let dataDir: string;
let db: DatabaseHandle;
let warnings: string[];

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'werkbank-vault-'));
  db = openDatabase(':memory:');
  warnings = [];
});
afterEach(() => {
  db.$client.close();
  rmSync(dataDir, { recursive: true, force: true });
});

function open(envKey: string | null = null) {
  const repos = createRepositories(db);
  const source = openKeySource({
    envKey,
    dataDir,
    hasSecrets: repos.secrets.list().length > 0,
    warn: (message) => warnings.push(message),
  });
  return { repos, vault: createVault(repos, source, createRedactor()) };
}

test('creates master.key with mode 600, warns once and encrypts with a fresh iv', () => {
  const { repos, vault } = open();
  expect(statSync(keyFilePath(dataDir)).mode & 0o777).toBe(0o600);
  expect(warnings).toHaveLength(1);
  const [a, b] = [vault.store(SECRET), vault.store(SECRET)];
  expect(repos.secrets.get(a)!.iv).not.toBe(repos.secrets.get(b)!.iv);
  expect(repos.secrets.get(a)!.ciphertext).not.toContain(SECRET);
  expect(open().vault.reveal(a)).toBe(SECRET);
  expect(warnings).toHaveLength(1);
});

test('a changed ciphertext, a wrong key and a missing key are rejected', () => {
  const { repos, vault } = open();
  const id = vault.store(SECRET);
  expect(() => open(generateKey().toString('base64')).vault.reveal(id)).toThrow(
    'decryption failed',
  );
  const tag = Buffer.from(repos.secrets.get(id)!.tag, 'base64');
  tag[0]! ^= 1;
  repos.secrets.update(id, { tag: tag.toString('base64') });
  expect(() => vault.reveal(id)).toThrow('decryption failed');
  rmSync(keyFilePath(dataDir));
  expect(() => open()).toThrow('Schlüssel wiederherstellen');
});

test('an invalid key is reported without repeating it', () => {
  expect(() => open('dG9vLXNob3J0')).toThrow(/^WERKBANK_MASTER_KEY: erwartet/);
});

test('rotate with a key file replaces the key; a running vault follows', () => {
  const { repos, vault } = open();
  const id = vault.store(SECRET);
  const before = readFileSync(keyFilePath(dataDir), 'utf8');
  expect(rotateSecrets({ db, dataDir, envKey: null, newEnvKey: null })).toEqual({
    version: 2,
    count: 1,
  });
  expect(readFileSync(keyFilePath(dataDir), 'utf8')).not.toBe(before);
  expect(readKeyFile(keyFilePath(dataDir)).map((k) => k.version)).toEqual([2]);
  expect(repos.secrets.get(id)!.key_version).toBe(2);
  expect(vault.reveal(id)).toBe(SECRET);
  expect(repos.secrets.get(vault.store(SECRET))!.key_version).toBe(2);
});

test('rotate with keys from the environment needs the new key', () => {
  const oldKey = generateKey().toString('base64');
  const newKey = generateKey().toString('base64');
  const id = open(oldKey).vault.store(SECRET);
  const rotate = (newEnvKey: string | null) =>
    rotateSecrets({ db, dataDir, envKey: oldKey, newEnvKey });
  expect(() => rotate(null)).toThrow('WERKBANK_MASTER_KEY_NEW');
  expect(rotate(newKey)).toEqual({ version: 2, count: 1 });
  expect(open(newKey).vault.reveal(id)).toBe(SECRET);
  expect(() => open(oldKey).vault.reveal(id)).toThrow();
});

test('a failed rotation keeps the old key and data', () => {
  const { repos, vault } = open();
  const good = vault.store(SECRET);
  const bad = vault.store(SECRET);
  repos.secrets.update(bad, { ciphertext: 'AAAA' });
  const before = readFileSync(keyFilePath(dataDir), 'utf8');
  expect(() => rotateSecrets({ db, dataDir, envKey: null, newEnvKey: null })).toThrow(
    'nichts geändert',
  );
  expect(readFileSync(keyFilePath(dataDir), 'utf8')).toBe(before);
  expect(repos.secrets.get(good)!.key_version).toBe(1);
});

test('loose permissions of the key file are tightened', () => {
  writeFileSync(keyFilePath(dataDir), generateKey().toString('base64'), { mode: 0o644 });
  open();
  expect(statSync(keyFilePath(dataDir)).mode & 0o777).toBe(0o600);
});

test('masking shows prefix and last four characters only', () => {
  expect(maskSecret('ghp_' + 'x'.repeat(30) + 'a1F3')).toBe('ghp_…a1F3');
  expect(maskSecret('sk-ant-api03-' + 'x'.repeat(30) + 'QQAA')).toBe('sk-ant-api03-…QQAA');
  expect(maskSecret('plain-value-1234')).toBe('…1234');
  expect(maskSecret('short123')).toBe('…');
});
