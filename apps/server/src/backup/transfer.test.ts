import {
  mkdtempSync,
  existsSync,
  symlinkSync,
  renameSync,
  writeFileSync,
  mkdirSync,
  rmSync,
} from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { test, expect } from 'vitest';
import { openDatabase, createRepositories } from '@werkbank/db';
import { lockServer } from '@werkbank/db/server-lock';
import { seal } from '../vault/vault.ts';
import { rehearseTransfer } from './transfer.ts';

test('cold move checks original key, files, counts and scheduler lock without running the restored app', async () => {
  const root = mkdtempSync(join(tmpdir(), 'runlane-move-'));
  try {
    const data = join(root, 'source');
    const dir = join(root, 'snapshots');
    const key = randomBytes(32);
    const db = openDatabase(join(data, 'werkbank.db'));
    const repos = createRepositories(db);
    repos.projects.create({ name: 'Demo', slug: 'demo', sort: 'a' });
    repos.secrets.create(seal('example', { version: 1, key }));
    db.$client.close();
    await expect(rehearseTransfer(data, dir, null)).rejects.toThrow('pausieren');
    const second = openDatabase(join(data, 'werkbank.db'));
    createRepositories(second).settings.setValue('automation_paused', true);
    second.$client.close();
    const unlock = lockServer(data);
    await expect(rehearseTransfer(data, dir, null)).rejects.toThrow('verwendet');
    unlock();
    await expect(rehearseTransfer(data, dir, randomBytes(32).toString('base64'))).rejects.toThrow(
      'Tresorschlüssel',
    );
    writeFileSync(join(data, 'master.key'), key.toString('base64'), { mode: 0o600 });
    for (const name of ['plugins', 'attachments']) {
      mkdirSync(join(data, name));
      writeFileSync(join(data, name, 'sample'), 'example');
    }
    const result = await rehearseTransfer(data, dir, null);
    expect(result).toMatchObject({
      key: 'ok',
      verifiedFiles: 2,
      inventory: { counts: { projects: 1, secrets: 1 } },
    });
    expect(existsSync(join(result.snapshot, 'master.key'))).toBe(false);
    if (process.platform !== 'win32') {
      const original = join(data, 'attachments');
      const outside = join(root, 'external');
      renameSync(original, outside);
      symlinkSync(outside, original, 'dir');
      await expect(rehearseTransfer(data, dir, null)).rejects.toThrow('Verknüpfung');
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
