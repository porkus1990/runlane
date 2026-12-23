import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  agentPidPath,
  exists,
  processStartTime,
  reapOrphans,
  removeAgentPid,
  writeAgentPid,
} from './orphans.ts';
import {
  acquireWorktreeLock,
  releaseWorktreeLock,
  worktreeLocked,
  WorktreeBusyError,
} from './worktree-lock.ts';

const linux = process.platform === 'linux';
let root: string;
const children: ChildProcess[] = [];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orphans-'));
});
afterEach(() => {
  // Only our own children are ever killed here.
  for (const child of children.splice(0)) {
    try {
      if (child.pid) process.kill(-child.pid, 'SIGKILL');
    } catch {
      // already gone
    }
  }
  rmSync(root, { recursive: true, force: true });
});

/** A harmless process in its own group, like an agent started by the runner. */
function sleeper(): ChildProcess & { pid: number } {
  const child = spawn('sleep', ['300'], { detached: true, stdio: 'ignore' });
  children.push(child);
  return child as ChildProcess & { pid: number };
}
const exited = (child: ChildProcess) =>
  new Promise<void>((resolve) =>
    child.exitCode !== null || child.signalCode !== null
      ? resolve()
      : child.once('exit', () => resolve()),
  );
const runDirOf = (id: string) => join(root, 'runs', id);

describe.skipIf(!linux)('reapOrphans (linux)', () => {
  test('a new runner ends the group a crashed runner left behind', async () => {
    const child = sleeper();
    await new Promise((resolve) => child.once('spawn', resolve));
    writeAgentPid(runDirOf('r1'), child.pid);
    expect(
      (readFileSync(agentPidPath(runDirOf('r1')), 'utf8').match(/"start":"\d+"/) ?? []).length,
    ).toBe(1);

    const logs: string[] = [];
    const count = await reapOrphans(root, { graceMs: 2_000, log: (_l, m) => logs.push(m) });
    await exited(child);

    expect(count).toBe(1);
    expect(exists(child.pid, true)).toBe(false);
    expect(existsSync(agentPidPath(runDirOf('r1')))).toBe(false);
    expect(logs.join()).toContain('r1');
  });

  test('a record with a different start time never touches the process', async () => {
    const child = sleeper();
    await new Promise((resolve) => child.once('spawn', resolve));
    mkdirSync(runDirOf('r2'), { recursive: true });
    writeFileSync(
      agentPidPath(runDirOf('r2')),
      JSON.stringify({ v: 1, pid: child.pid, start: '1', at: '' }),
    );

    expect(await reapOrphans(root, { graceMs: 100 })).toBe(0);
    expect(exists(child.pid, true)).toBe(true);
    expect(existsSync(agentPidPath(runDirOf('r2')))).toBe(false);
  });

  test('a record without a start time is not trusted', async () => {
    const child = sleeper();
    await new Promise((resolve) => child.once('spawn', resolve));
    mkdirSync(runDirOf('r3'), { recursive: true });
    writeFileSync(
      agentPidPath(runDirOf('r3')),
      JSON.stringify({ v: 1, pid: child.pid, start: null, at: '' }),
    );
    expect(await reapOrphans(root, { graceMs: 100 })).toBe(0);
    expect(exists(child.pid, true)).toBe(true);
  });

  test('garbage and dead groups only lose their file', async () => {
    mkdirSync(runDirOf('r4'), { recursive: true });
    writeFileSync(agentPidPath(runDirOf('r4')), 'not json');
    expect(await reapOrphans(root)).toBe(0);
    expect(existsSync(agentPidPath(runDirOf('r4')))).toBe(false);
  });

  test('the file has mode 0600 and a finished run removes it', async () => {
    const child = sleeper();
    await new Promise((resolve) => child.once('spawn', resolve));
    writeAgentPid(runDirOf('r5'), child.pid);
    const { statSync } = await import('node:fs');
    expect(statSync(agentPidPath(runDirOf('r5'))).mode & 0o777).toBe(0o600);
    // A group that is still alive keeps its record for the next start.
    await removeAgentPid(runDirOf('r5'));
    expect(existsSync(agentPidPath(runDirOf('r5')))).toBe(true);
    process.kill(-child.pid, 'SIGKILL');
    await exited(child);
    await removeAgentPid(runDirOf('r5'));
    expect(existsSync(agentPidPath(runDirOf('r5')))).toBe(false);
  });

  test('start time of our own process is readable', () => {
    expect(processStartTime(process.pid)).toMatch(/^\d+$/);
    expect(processStartTime(2 ** 22 + 12345)).toBeNull();
  });
});

describe('worktree lock', () => {
  test('a second run on the same worktree fails cleanly', () => {
    acquireWorktreeLock(root, 'DEMO-1-1', 'run-a');
    expect(() => acquireWorktreeLock(root, 'DEMO-1-1', 'run-b')).toThrow(WorktreeBusyError);
    expect(() => acquireWorktreeLock(root, 'DEMO-1-1', 'run-b')).toThrow(/run-a/);
    expect(worktreeLocked(root, 'DEMO-1-1')).toBe(true);
    acquireWorktreeLock(root, 'DEMO-2-1', 'run-c');
    releaseWorktreeLock(root, 'DEMO-1-1');
    expect(worktreeLocked(root, 'DEMO-1-1')).toBe(false);
    acquireWorktreeLock(root, 'DEMO-1-1', 'run-b');
  });

  test('a lock of a dead process is taken over', async () => {
    const child = spawn('sleep', ['0'], { stdio: 'ignore' });
    await exited(child);
    mkdirSync(join(root, 'locks'), { recursive: true });
    writeFileSync(
      join(root, 'locks', 'DEMO-1-1.lock'),
      JSON.stringify({ runId: 'old', pid: child.pid, start: null, at: '' }),
    );
    expect(worktreeLocked(root, 'DEMO-1-1')).toBe(false);
    acquireWorktreeLock(root, 'DEMO-1-1', 'new');
    expect(JSON.parse(readFileSync(join(root, 'locks', 'DEMO-1-1.lock'), 'utf8')).runId).toBe(
      'new',
    );
  });

  test.skipIf(!linux)('a live pid with another start time counts as stale', () => {
    mkdirSync(join(root, 'locks'), { recursive: true });
    writeFileSync(
      join(root, 'locks', 'X-1-1.lock'),
      JSON.stringify({ runId: 'old', pid: process.pid, start: '1', at: '' }),
    );
    acquireWorktreeLock(root, 'X-1-1', 'new');
  });

  test('an unreadable lock is replaced', () => {
    mkdirSync(join(root, 'locks'), { recursive: true });
    writeFileSync(join(root, 'locks', 'X-2-1.lock'), '{');
    acquireWorktreeLock(root, 'X-2-1', 'new');
  });
});
