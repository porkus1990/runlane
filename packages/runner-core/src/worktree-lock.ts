/**
 * File lock per worktree (HL-1). `Worktrees` already knows in memory which folders are in use;
 * this adds a lock that survives restarts and is visible to a second runner process on the same
 * data folder. Created exclusively (`wx`); it names run, process and start time of its owner, so a
 * lock of a dead process is recognised as stale and taken over.
 */
import { SystemError } from '@runlane/shared';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { exists, processStartTime } from './orphans.ts';

export interface LockRecord {
  runId: string | null;
  pid: number;
  start: string | null;
  at: string;
}

export class WorktreeBusyError extends SystemError {
  constructor(name: string, holder: LockRecord) {
    super('log.worktree_busy', { name, run: holder.runId ?? '?', pid: holder.pid });
    this.name = 'WorktreeBusyError';
  }
}

function read(path: string): LockRecord | null {
  try {
    const value = JSON.parse(readFileSync(path, 'utf8')) as Partial<LockRecord>;
    if (!Number.isInteger(value.pid)) return null;
    return {
      runId: typeof value.runId === 'string' ? value.runId : null,
      pid: value.pid as number,
      start: typeof value.start === 'string' ? value.start : null,
      at: typeof value.at === 'string' ? value.at : '',
    };
  } catch {
    return null;
  }
}

/** Whether the owner of a lock still exists; a reused pid is told apart by the start time. */
function alive(record: LockRecord): boolean {
  if (!exists(record.pid, false)) return false;
  if (record.start === null) return true;
  const current = processStartTime(record.pid);
  return current === null || current === record.start;
}

function lockPath(dataDir: string, name: string): string {
  return join(dataDir, 'locks', `${name}.lock`);
}

/** Takes the lock or throws `WorktreeBusyError`. A stale lock is replaced. */
export function acquireWorktreeLock(dataDir: string, name: string, runId: string | null): void {
  const path = lockPath(dataDir, name);
  mkdirSync(join(dataDir, 'locks'), { recursive: true, mode: 0o700 });
  const record: LockRecord = {
    runId,
    pid: process.pid,
    start: processStartTime(process.pid),
    at: new Date().toISOString(),
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(path, JSON.stringify(record), { flag: 'wx', mode: 0o600 });
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const holder = read(path);
      if (holder && alive(holder)) throw new WorktreeBusyError(name, holder);
      // Stale or unreadable: remove it and try the exclusive create once more.
      rmSync(path, { force: true });
    }
  }
  const holder = read(path);
  throw holder
    ? new WorktreeBusyError(name, holder)
    : new Error(`Sperre für ${name} nicht zu bekommen.`);
}

/** Whether a live process holds the lock. */
export function worktreeLocked(dataDir: string, name: string): boolean {
  const holder = read(lockPath(dataDir, name));
  return holder !== null && alive(holder);
}

export function releaseWorktreeLock(dataDir: string, name: string): void {
  rmSync(lockPath(dataDir, name), { force: true });
}
