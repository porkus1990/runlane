import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import {
  dirSize,
  DiskLowError,
  ensureRoom,
  storageLimits,
  type Reclaimable,
  type RoomDeps,
} from './storage.ts';

const MB = 1024 * 1024;

describe('storageLimits', () => {
  test('defaults: no quota, 1024 MB free, 60 days', () => {
    expect(storageLimits({})).toEqual({ maxBytes: 0, minFreeBytes: 1024 * MB, mirrorDays: 60 });
  });

  test('reads the variables; unusable values mean the default', () => {
    expect(
      storageLimits({
        RUNLANE_RUNNER_MAX_GB: '2',
        RUNLANE_RUNNER_MIN_FREE_MB: '10',
        RUNLANE_MIRROR_DAYS: '0',
      }),
    ).toEqual({ maxBytes: 2048 * MB, minFreeBytes: 10 * MB, mirrorDays: 0 });
    expect(
      storageLimits({
        RUNLANE_RUNNER_MAX_GB: 'x',
        RUNLANE_RUNNER_MIN_FREE_MB: '-1',
        RUNLANE_MIRROR_DAYS: '',
      }),
    ).toEqual({ maxBytes: 0, minFreeBytes: 1024 * MB, mirrorDays: 60 });
  });
});

/** A disk where every removed item frees `size` bytes. */
function fakeDisk(options: {
  used: number;
  free: number;
  worktrees: Array<{ path: string; mtimeMs: number; size?: number; busy?: boolean }>;
  mirrors?: Array<{ path: string; mtimeMs: number; size?: number }>;
}) {
  const removed: string[] = [];
  const state = { used: options.used, free: options.free };
  const item = (x: {
    path: string;
    mtimeMs: number;
    size?: number;
    busy?: boolean;
  }): Reclaimable => ({
    path: x.path,
    mtimeMs: x.mtimeMs,
    remove: async () => {
      if (x.busy) return false;
      removed.push(x.path);
      state.used -= x.size ?? 100 * MB;
      state.free += x.size ?? 100 * MB;
      return true;
    },
  });
  const deps: RoomDeps = {
    used: async () => state.used,
    free: async () => state.free,
    worktrees: async () => options.worktrees.map(item),
    mirrors: async () => (options.mirrors ?? []).map(item),
  };
  return { deps, removed };
}

describe('ensureRoom', () => {
  const limits = { maxBytes: 1000 * MB, minFreeBytes: 0, mirrorDays: 60 };

  test('does nothing without limits or when there is room', async () => {
    const disk = fakeDisk({ used: 5000 * MB, free: 0, worktrees: [{ path: 'a', mtimeMs: 1 }] });
    await ensureRoom({ maxBytes: 0, minFreeBytes: 0, mirrorDays: 60 }, disk.deps);
    const fits = fakeDisk({ used: 900 * MB, free: 0, worktrees: [{ path: 'a', mtimeMs: 1 }] });
    await ensureRoom(limits, fits.deps);
    expect([...disk.removed, ...fits.removed]).toEqual([]);
  });

  test('removes the oldest finished worktrees first and stops when there is room', async () => {
    const disk = fakeDisk({
      used: 1150 * MB,
      free: 0,
      worktrees: [
        { path: 'new', mtimeMs: 300 },
        { path: 'old', mtimeMs: 100 },
        { path: 'mid', mtimeMs: 200 },
      ],
    });
    await ensureRoom(limits, disk.deps);
    expect(disk.removed).toEqual(['old', 'mid']);
  });

  test('skips what is in use and touches mirrors only after the worktrees', async () => {
    const disk = fakeDisk({
      used: 1300 * MB,
      free: 0,
      worktrees: [
        { path: 'running', mtimeMs: 1, busy: true },
        { path: 'done', mtimeMs: 2 },
      ],
      mirrors: [{ path: 'mirror', mtimeMs: 0, size: 400 * MB }],
    });
    await ensureRoom(limits, disk.deps);
    expect(disk.removed).toEqual(['done', 'mirror']);
  });

  test('refuses with runner_disk_low and the reason when it is not enough', async () => {
    const disk = fakeDisk({
      used: 5000 * MB,
      free: 0,
      worktrees: [
        { path: 'running', mtimeMs: 1, busy: true },
        { path: 'done', mtimeMs: 2 },
      ],
    });
    const error = await ensureRoom(limits, disk.deps).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DiskLowError);
    expect((error as DiskLowError).exitReason).toBe('runner_disk_low');
    expect((error as DiskLowError).message).toContain('RUNLANE_RUNNER_MAX_GB');
    expect(disk.removed).toEqual(['done']);
  });

  test('free space below the minimum is made up by removing, else refused', async () => {
    const minFree = { maxBytes: 0, minFreeBytes: 500 * MB, mirrorDays: 60 };
    const ok = fakeDisk({
      used: 0,
      free: 450 * MB,
      worktrees: [{ path: 'a', mtimeMs: 1, size: 100 * MB }],
    });
    await ensureRoom(minFree, ok.deps);
    expect(ok.removed).toEqual(['a']);

    const low = fakeDisk({ used: 0, free: 10 * MB, worktrees: [] });
    await expect(ensureRoom(minFree, low.deps)).rejects.toThrow('RUNLANE_RUNNER_MIN_FREE_MB');
  });

  test('an unknown amount of free space is not an obstacle', async () => {
    const disk = fakeDisk({ used: 0, free: 0, worktrees: [] });
    await ensureRoom(
      { maxBytes: 0, minFreeBytes: 500 * MB, mirrorDays: 60 },
      { ...disk.deps, free: async () => null },
    );
  });
});

describe('dirSize', () => {
  let dir: string;
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test('adds up files in nested folders', async () => {
    dir = mkdtempSync(join(tmpdir(), 'rl-size-'));
    mkdirSync(join(dir, 'a', 'b'), { recursive: true });
    writeFileSync(join(dir, 'x'), 'x'.repeat(100));
    writeFileSync(join(dir, 'a', 'b', 'y'), 'y'.repeat(50));
    expect(await dirSize(dir)).toBeGreaterThanOrEqual(150);
    expect(await dirSize(join(dir, 'missing'))).toBe(0);
  });
});
