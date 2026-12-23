/** Single instance per data directory (HO-2). */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { openDatabase } from '@runlane/db';
import { acquireInstanceLock, hostHash, InstanceBusyError, LOCK_FILE } from './instance-lock.ts';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'lock-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const file = () => join(dir, LOCK_FILE);

test('the lock names pid, start time and a host hash, and goes away on release', () => {
  const lock = acquireInstanceLock(dir);
  const record = JSON.parse(readFileSync(file(), 'utf8'));
  expect(record).toMatchObject({ pid: process.pid, host: hostHash() });
  expect(record.host).not.toContain(hostname());
  lock.release();
  expect(existsSync(file())).toBe(false);
});

test('a second server on the same directory does not start and names the holder', () => {
  const first = acquireInstanceLock(dir);
  expect(() => acquireInstanceLock(dir)).toThrow(InstanceBusyError);
  try {
    acquireInstanceLock(dir);
  } catch (error) {
    expect((error as InstanceBusyError).message).toContain(String(process.pid));
  }
  first.release();
  acquireInstanceLock(dir).release();
});

test('a lock of a dead process is taken over', async () => {
  const child = spawn(process.execPath, ['-e', '0']);
  await new Promise((resolve) => child.on('exit', resolve));
  writeFileSync(
    file(),
    JSON.stringify({ pid: child.pid, start: '1', host: hostHash(), at: 'earlier' }),
  );
  const lock = acquireInstanceLock(dir);
  expect(JSON.parse(readFileSync(file(), 'utf8')).pid).toBe(process.pid);
  lock.release();
});

test('a reused pid with another start time counts as stale', () => {
  writeFileSync(
    file(),
    JSON.stringify({ pid: process.pid, start: 'other', host: hostHash(), at: 'earlier' }),
  );
  const lock = acquireInstanceLock(dir, { startTimeOf: (pid) => (pid === 424242 ? 'x' : 'now') });
  lock.release();
});

test('a lock from another host is taken over when nothing holds the database', () => {
  writeFileSync(file(), JSON.stringify({ pid: 1, start: null, host: 'elsewhere', at: 'earlier' }));
  acquireInstanceLock(dir).release();
});

test('another process with the database open blocks the start (two containers on one volume)', () => {
  const db = openDatabase(join(dir, 'runlane.db'));
  try {
    writeFileSync(
      file(),
      JSON.stringify({ pid: 1, start: null, host: 'elsewhere', at: 'earlier' }),
    );
    expect(() => acquireInstanceLock(dir)).toThrow(InstanceBusyError);
  } finally {
    db.$client.close();
  }
  acquireInstanceLock(dir).release();
});

test('release leaves a lock that belongs to someone else', () => {
  const lock = acquireInstanceLock(dir, { pid: 1111 });
  writeFileSync(file(), JSON.stringify({ pid: 2222, start: null, host: hostHash(), at: '' }));
  lock.release();
  expect(existsSync(file())).toBe(true);
});
