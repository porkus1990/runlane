import { chmodSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { secureDatabaseFiles } from './data-permissions.ts';

test.skipIf(!process.getuid)(
  'database files become owner only, the folder is only reported',
  () => {
    const dir = mkdtempSync(join(tmpdir(), 'rl-perm-'));
    try {
      chmodSync(dir, 0o755);
      const file = join(dir, 'runlane.db');
      for (const path of [file, `${file}-wal`, `${file}-shm`]) {
        writeFileSync(path, 'x');
        chmodSync(path, 0o644);
      }
      const warnings: string[] = [];
      secureDatabaseFiles(file, dir, { warn: (m) => warnings.push(m) });
      for (const path of [file, `${file}-wal`, `${file}-shm`]) {
        expect(statSync(path).mode & 0o777).toBe(0o600);
      }
      expect(statSync(dir).mode & 0o777).toBe(0o755);
      expect(warnings).toHaveLength(1);

      // A file of another user is left alone and reported.
      chmodSync(file, 0o644);
      secureDatabaseFiles(file, dir, { warn: (m) => warnings.push(m) }, process.getuid!() + 1);
      expect(statSync(file).mode & 0o777).toBe(0o644);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
