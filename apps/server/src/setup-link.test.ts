import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { SETUP_LINK_FILE } from './auth/owner.ts';
import { createTestApp } from './testing/app.ts';

const TOKEN = 'setup-token-for-link-tests';
const OWNER = { email: 'new@example.org', name: 'New', password: 'long-enough-password' };
let dir: string;
let stdout: string[];
const logLines: string[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'runlane-setup-'));
  stdout = [];
  logLines.length = 0;
  vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array) => {
    stdout.push(String(chunk));
    return true;
  }) as never);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

const start = () =>
  createTestApp(
    { RUNLANE_OWNER_EMAIL: '', RUNLANE_SETUP_TOKEN: TOKEN, RUNLANE_DATA: dir },
    { write: (line) => void logLines.push(line) },
  );

test('the link goes to stdout and a 0600 file, never to the logger, and the file goes after setup', async () => {
  const app = await start();
  const file = join(dir, SETUP_LINK_FILE);
  expect(stdout.join('')).toContain(`/setup#token=${TOKEN}`);
  expect(readFileSync(file, 'utf8')).toContain(`/setup#token=${TOKEN}`);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(logLines.join('')).not.toContain(TOKEN);
  expect(logLines.join('')).toContain('Einrichtung ausstehend');

  const bad = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    payload: { ...OWNER, token: 'wrong' },
  });
  expect(bad.statusCode).toBe(403);
  expect(existsSync(file)).toBe(true);

  const done = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    payload: { ...OWNER, token: TOKEN },
  });
  expect(done.statusCode).toBe(201);
  expect(existsSync(file)).toBe(false);
  expect(logLines.join('')).not.toContain(TOKEN);
  await app.close();
});

test('a second start before the setup writes a valid link again', async () => {
  const first = await start();
  await first.close();
  rmSync(join(dir, SETUP_LINK_FILE));
  stdout.length = 0;
  const second = await start();
  expect(readFileSync(join(dir, SETUP_LINK_FILE), 'utf8')).toContain(TOKEN);
  expect(stdout.join('')).toContain(TOKEN);
  expect(second.ctx.setupToken).toBe(TOKEN);
  await second.close();
});

test('a random token (none configured) is also kept out of the log', async () => {
  const app = await createTestApp(
    { RUNLANE_OWNER_EMAIL: '', RUNLANE_DATA: dir },
    { write: (line) => void logLines.push(line) },
  );
  const token = app.ctx.setupToken!;
  expect(token.length).toBeGreaterThan(20);
  expect(readFileSync(join(dir, SETUP_LINK_FILE), 'utf8')).toContain(token);
  expect(logLines.join('')).not.toContain(token);
  await app.close();
});
