import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { DEFAULT_WORKTREE_DAYS, removeEmptyRunDirs, worktreeDays } from './cleanup.ts';

let data: string;
beforeEach(() => {
  data = mkdtempSync(join(tmpdir(), 'wb-clean-'));
});
afterEach(() => rmSync(data, { recursive: true, force: true }));

describe('cleanup', () => {
  test('removes empty run folders, keeps files and active runs', async () => {
    const path = (...parts: string[]) => join(data, 'runs', ...parts);
    for (const dir of [['empty', 'work'], ['full', 'work'], ['active', 'work'], ['card-1']]) {
      mkdirSync(path(...dir), { recursive: true });
    }
    writeFileSync(path('full', 'work', 'a.txt'), 'a');

    await removeEmptyRunDirs(data, (name) => name === 'active');

    expect(existsSync(path('empty'))).toBe(false);
    expect(existsSync(path('card-1'))).toBe(false);
    expect(existsSync(path('full', 'work', 'a.txt'))).toBe(true);
    expect(existsSync(path('active', 'work'))).toBe(true);
  });

  test('reads the age of worktrees', () => {
    expect(worktreeDays('3')).toBe(3);
    expect(worktreeDays('0')).toBe(0);
    for (const value of [undefined, '', 'x', '-1']) {
      expect(worktreeDays(value)).toBe(DEFAULT_WORKTREE_DAYS);
    }
  });
});
