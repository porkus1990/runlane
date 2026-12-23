import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { loadConfig } from './config.ts';
import { attachEnvLogger, resetEnvAliasState, SECRET_FILE_MAX_BYTES } from './env.ts';
import { createTestApp } from './testing/app.ts';

const KEY = Buffer.alloc(32, 7).toString('base64');
const TOKEN = 'm'.repeat(40);
let dir: string;
const warn = vi.fn<(message: string) => void>();

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'runlane-secret-'));
  warn.mockReset();
  attachEnvLogger({ warn });
});
afterEach(() => {
  resetEnvAliasState();
  rmSync(dir, { recursive: true, force: true });
});

function secretFile(content: string, mode = 0o600, name = 'secret'): string {
  const path = join(dir, name);
  writeFileSync(path, content);
  chmodSync(path, mode);
  return path;
}

test('value only and file only both work; trailing line break is removed', () => {
  expect(loadConfig({ RUNLANE_METRICS_TOKEN: TOKEN }).metricsToken).toBe(TOKEN);
  const file = secretFile(`${TOKEN}\n`);
  expect(loadConfig({ RUNLANE_METRICS_TOKEN_FILE: file }).metricsToken).toBe(TOKEN);
  expect(loadConfig({ RUNLANE_MASTER_KEY_FILE: secretFile(`${KEY}\r\n`) }).masterKey).toBe(KEY);
  expect(warn).not.toHaveBeenCalled();
});

test('the old WERKBANK_ spelling of the file variable is an alias', () => {
  const file = secretFile(TOKEN);
  expect(loadConfig({ WERKBANK_METRICS_TOKEN_FILE: file }).metricsToken).toBe(TOKEN);
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('WERKBANK_METRICS_TOKEN_FILE'));
});

test('all secret variables accept a file', () => {
  const config = loadConfig({
    RUNLANE_OIDC_ISSUER: 'https://idp.example.org',
    RUNLANE_OIDC_CLIENT_ID: 'client',
    RUNLANE_OIDC_OWNER_SUB: 'sub',
    RUNLANE_PUBLIC_URL: 'https://runlane.example.org',
    RUNLANE_OIDC_CLIENT_SECRET_FILE: secretFile('oidc-secret', 0o600, 'a'),
    RUNLANE_OWNER_EMAIL: 'o@example.org',
    RUNLANE_OWNER_PASSWORD_FILE: secretFile('a-long-password-123', 0o600, 'b'),
    RUNLANE_SETUP_TOKEN_FILE: secretFile('s'.repeat(20), 0o600, 'c'),
  });
  expect(config.oidc?.secret).toBe('oidc-secret');
  expect(config.owner?.password).toBe('a-long-password-123');
  expect(config.setupToken).toBe('s'.repeat(20));
});

test('value and file together are a startup error without the value', () => {
  const file = secretFile(TOKEN);
  const run = () => loadConfig({ RUNLANE_METRICS_TOKEN: TOKEN, RUNLANE_METRICS_TOKEN_FILE: file });
  expect(run).toThrow(/RUNLANE_METRICS_TOKEN und RUNLANE_METRICS_TOKEN_FILE/);
  expect(run).not.toThrow(new RegExp(TOKEN));
});

test('missing file, directory, empty file and oversized file are startup errors', () => {
  expect(() => loadConfig({ RUNLANE_METRICS_TOKEN_FILE: join(dir, 'nope') })).toThrow(
    /RUNLANE_METRICS_TOKEN_FILE.*unbrauchbar/,
  );
  mkdirSync(join(dir, 'sub'));
  expect(() => loadConfig({ RUNLANE_METRICS_TOKEN_FILE: join(dir, 'sub') })).toThrow(
    /keine normale Datei/,
  );
  expect(() => loadConfig({ RUNLANE_METRICS_TOKEN_FILE: secretFile('\n') })).toThrow(/leer/);
  const big = secretFile('x'.repeat(SECRET_FILE_MAX_BYTES + 1), 0o600, 'big');
  expect(() => loadConfig({ RUNLANE_METRICS_TOKEN_FILE: big })).toThrow(/größer als 64 KiB/);
});

test('a file readable by group or others warns, but works; the value is never logged', () => {
  const file = secretFile(TOKEN, 0o644);
  expect(loadConfig({ RUNLANE_METRICS_TOKEN_FILE: file }).metricsToken).toBe(TOKEN);
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn.mock.calls[0]?.[0]).toMatch(/RUNLANE_METRICS_TOKEN_FILE/);
  expect(JSON.stringify(warn.mock.calls)).not.toContain(TOKEN);
});

test('an invalid value read from a file is still validated', () => {
  expect(() => loadConfig({ RUNLANE_METRICS_TOKEN_FILE: secretFile('short') })).toThrow(
    /RUNLANE_METRICS_TOKEN/,
  );
});

test('empty RUNLANE_MASTER_KEY counts as unset and uses the key file with a warning', async () => {
  expect(loadConfig({ RUNLANE_MASTER_KEY: '' }).masterKey).toBeNull();
  const lines: string[] = [];
  const app = await createTestApp(
    { RUNLANE_MASTER_KEY: '', RUNLANE_DATA: join(dir, 'data') },
    { write: (line) => lines.push(line) },
  );
  await app.ready();
  expect(lines.join('')).toContain('neben der Datenbank');
  await app.close();
});

test('RUNLANE_REQUIRE_EXTERNAL_KEY=1 without an external key is a startup error', () => {
  expect(() => loadConfig({ RUNLANE_REQUIRE_EXTERNAL_KEY: '1' })).toThrow(/MASTER_KEY/);
  expect(() => loadConfig({ RUNLANE_REQUIRE_EXTERNAL_KEY: '1', RUNLANE_MASTER_KEY: '' })).toThrow();
  expect(loadConfig({ RUNLANE_REQUIRE_EXTERNAL_KEY: '1', RUNLANE_MASTER_KEY: KEY }).masterKey).toBe(
    KEY,
  );
  expect(
    loadConfig({
      RUNLANE_REQUIRE_EXTERNAL_KEY: '1',
      RUNLANE_MASTER_KEY_FILE: secretFile(KEY),
    }).requireExternalKey,
  ).toBe(true);
});

test('owner password still set after setup: warning without the password', async () => {
  const lines: string[] = [];
  const app = await createTestApp({}, { write: (line) => lines.push(line) });
  await app.ready();
  const out = lines.join('');
  expect(out).toContain('kann entfernt werden');
  expect(out).not.toContain('test-password-123');
  await app.close();
});

test('no owner password in the environment: no warning', async () => {
  const lines: string[] = [];
  const app = await createTestApp(
    { RUNLANE_OWNER_EMAIL: '', RUNLANE_OWNER_PASSWORD: '' },
    { write: (line) => lines.push(line) },
  );
  await app.ready();
  expect(lines.join('')).not.toContain('kann entfernt werden');
  await app.close();
});
