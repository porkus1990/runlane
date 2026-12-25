/**
 * Disk space of the runner's data folder (HL-9): optional quota, minimum free space and the age
 * after which unused mirrors are removed. The decisions live here as small functions with injected
 * dependencies; `runner.ts` plugs in the real file system and `Worktrees`.
 */
import { SystemError } from '@runlane/shared';
import { lstat, readdir, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { readEnv } from './env-alias.ts';

export const DEFAULT_MIRROR_DAYS = 60;
export const DEFAULT_MIN_FREE_MB = 1024;
const MB = 1024 * 1024;
const GB = 1024 * MB;

export interface StorageLimits {
  /** Quota for the whole data folder in bytes; 0 = none. */
  maxBytes: number;
  /** Free space on the volume below which a run is refused; 0 = no check. */
  minFreeBytes: number;
  /** Days without use after which a mirror is removed; 0 = never. */
  mirrorDays: number;
}

function number(value: string | undefined, fallback: number, integer = false): number {
  const parsed = value?.trim() ? Number(value) : NaN;
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return integer ? Math.floor(parsed) : parsed;
}

/** `RUNLANE_RUNNER_MAX_GB`, `RUNLANE_RUNNER_MIN_FREE_MB`, `RUNLANE_MIRROR_DAYS`; unreadable means default. */
export function storageLimits(env: Record<string, string | undefined>): StorageLimits {
  return {
    maxBytes: Math.floor(number(readEnv(env, 'RUNNER_MAX_GB'), 0) * GB),
    minFreeBytes: number(readEnv(env, 'RUNNER_MIN_FREE_MB'), DEFAULT_MIN_FREE_MB) * MB,
    mirrorDays: number(readEnv(env, 'MIRROR_DAYS'), DEFAULT_MIRROR_DAYS),
  };
}

/** Raised before a run starts when there is not enough room; the run ends with `runner_disk_low`. */
export class DiskLowError extends SystemError {
  readonly exitReason = 'runner_disk_low';
  constructor(shortage: Shortage) {
    super(shortage.code, shortage.params);
    this.name = 'DiskLowError';
  }
}

/** Bytes used by a folder tree (symbolic links are counted, never followed). */
export async function dirSize(path: string): Promise<number> {
  let total = 0;
  for (const entry of await readdir(path, { withFileTypes: true }).catch(() => [])) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) total += await dirSize(child);
    else total += (await lstat(child).catch(() => null))?.size ?? 0;
  }
  return total;
}

/** Free bytes on the volume of `path`, or `null` where the platform cannot tell. */
export async function freeBytes(path: string): Promise<number | null> {
  try {
    const info = await statfs(path);
    return Number(info.bavail) * Number(info.bsize);
  } catch {
    return null;
  }
}

export interface Reclaimable {
  /** Oldest first. `remove` returns false if the item turned out to be in use after all. */
  path: string;
  mtimeMs: number;
  remove(): Promise<boolean>;
}

export interface RoomDeps {
  used(): Promise<number>;
  free(): Promise<number | null>;
  /** Finished worktrees, asked first. */
  worktrees(): Promise<Reclaimable[]>;
  /** Mirrors nobody works in, asked when worktrees were not enough. */
  mirrors(): Promise<Reclaimable[]>;
  log?(message: string): void;
}

interface Shortage {
  code: 'log.disk_quota' | 'log.disk_free';
  params: Record<string, number>;
}

/** Why the limits are not met, or `null` if they are. */
async function shortage(limits: StorageLimits, deps: RoomDeps): Promise<Shortage | null> {
  if (limits.maxBytes > 0) {
    const used = await deps.used();
    if (used > limits.maxBytes) {
      return {
        code: 'log.disk_quota',
        params: { used: Math.ceil(used / MB), max: Math.floor(limits.maxBytes / MB) },
      };
    }
  }
  if (limits.minFreeBytes > 0) {
    const free = await deps.free();
    if (free !== null && free < limits.minFreeBytes) {
      return {
        code: 'log.disk_free',
        params: { free: Math.floor(free / MB), min: Math.ceil(limits.minFreeBytes / MB) },
      };
    }
  }
  return null;
}

/**
 * Makes sure a run may start: removes the oldest finished worktrees, then unused mirrors, until the
 * quota and the minimum of free space hold. Never touches what is in use (the `remove` callbacks
 * refuse). Throws `DiskLowError` with the reason if the room cannot be made.
 */
export async function ensureRoom(limits: StorageLimits, deps: RoomDeps): Promise<void> {
  let reason = await shortage(limits, deps);
  if (reason === null) return;
  for (const list of [deps.worktrees, deps.mirrors]) {
    const items = (await list()).sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const item of items) {
      if (!(await item.remove().catch(() => false))) continue;
      deps.log?.(`Platz geschaffen: ${item.path} entfernt.`);
      reason = await shortage(limits, deps);
      if (reason === null) return;
    }
  }
  throw new DiskLowError(reason);
}
