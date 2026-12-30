import { defaultAutomationPolicy } from '@runlane/shared/automation';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRepositories, openDatabase } from '@runlane/db';
import { buildApp } from '../app.ts';
import { loadConfig } from '../config.ts';
import { seal } from '../vault/vault.ts';
import { backupCommand } from './cli.ts';
import { createBackup } from './create.ts';
import { listBackups } from './files.ts';
import { recoveryReport, confirmRecovery, assertRecoveryComplete } from './recovery.ts';
import { restoreBackup } from './restore.ts';
import { runScheduledBackup } from './schedule.ts';

const key = randomBytes(32);
const keyLine = `1:${key.toString('base64')}\n`;
let root: string;
let dataDir: string;
let backupDir: string;

const database = () => openDatabase(join(dataDir, 'runlane.db'));

/** A data folder with one secret, one attachment, a repo and a key file. */
function seed() {
  const db = database();
  createRepositories(db).secrets.create(seal('token', { version: 1, key }));
  db.$client.close();
  for (const folder of ['attachments', 'repos']) {
    mkdirSync(join(dataDir, folder), { recursive: true });
    writeFileSync(join(dataDir, folder, 'file.txt'), 'original');
  }
  writeFileSync(join(dataDir, 'master.key'), keyLine);
}

const secretCount = () => {
  const db = database();
  const count = createRepositories(db).secrets.list().length;
  db.$client.close();
  return count;
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'runlane-backup-'));
  dataDir = join(root, 'data');
  backupDir = join(dataDir, 'backups');
  mkdirSync(dataDir);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

describe('backup and restore', () => {
  it('RA44 blocks replay of a delivery confirmed after the snapshot, including after another restart', async () => {
    seed();
    const db = database();
    const repos = createRepositories(db);
    const item = repos.notificationDeliveries.create({
      channel: 'ntfy',
      event_kind: 'alert',
      next_attempt_at: new Date().toISOString(),
    });
    const backup = await createBackup({ dataDir, backupDir, kind: 'manual', client: db.$client });
    db.$client
      .prepare("UPDATE notification_deliveries SET status='sent',updated_at=? WHERE id=?")
      .run(new Date().toISOString(), item.id);
    db.$client.close();
    restoreBackup({ source: backup.path, dataDir, envKey: null, requireKey: true });
    const recovered = database();
    try {
      const data = createRepositories(recovered);
      expect(() => assertRecoveryComplete(data)).toThrow('gesperrt');
      const report = recoveryReport(recovered);
      const approved = {
        ...report,
        checked_through: 'outbox-log',
        items: report.items.map((v) => ({ ...v, outcome: 'confirmed', reference: 'receipt-42' })),
      };
      const config = { dataDir, masterKey: null };
      expect(() =>
        confirmRecovery(recovered, config, {
          ...approved,
          items: approved.items.map((i) => ({ ...i, outcome: 'not_sent' })),
        }),
      ).toThrow('Spätere Belege');
      confirmRecovery(recovered, config, approved);
    } finally {
      recovered.$client.close();
    }
    const again = database();
    try {
      const data = createRepositories(again);
      assertRecoveryComplete(data);
      expect(data.notificationDeliveries.get(item.id)?.status).toBe('sent');
      expect(data.notificationDeliveries.due('9999', 10)).toHaveLength(0);
    } finally {
      again.$client.close();
    }
  });
  it('restoring an enabled project fences earlier grants before the first worker sweep', async () => {
    seed();
    const db = database();
    const repos = createRepositories(db);
    const project = repos.projects.create({ name: 'Recovery', slug: 'recovery', sort: 'a0' });
    const activated_at = '2025-01-01T00:00:00.000Z';
    repos.automation.policies.create({
      id: project.id,
      project_id: project.id,
      activated_at,
      activated_by: 'user:test',
      policy: { ...defaultAutomationPolicy, mode: 'auto', version: 3 },
    });
    db.$client.close();
    const backup = await createBackup({ dataDir, backupDir, kind: 'manual' });
    restoreBackup({ source: backup.path, dataDir, envKey: null, requireKey: true });
    const restored = database();
    try {
      const data = createRepositories(restored);
      expect(data.settings.getValue('automation_paused')).toBe(true);
      const policy = data.automation.policies.get(project.id)!;
      expect(policy.policy).toMatchObject({ paused: true, version: 4 });
      expect(policy.activated_at).not.toBe(activated_at);
    } finally {
      restored.$client.close();
    }
  });
  it('restores database and folders and keeps the previous data', async () => {
    seed();
    const backup = await createBackup({ dataDir, backupDir, kind: 'manual' });
    expect(existsSync(join(backup.path, 'repos'))).toBe(false);
    expect(existsSync(join(backup.path, 'master.key'))).toBe(false);
    expect(existsSync(join(backup.path, 'runlane.db-wal'))).toBe(false);

    const db = database();
    const { secrets } = createRepositories(db);
    secrets.delete(secrets.list()[0]!.id);
    db.$client.close();
    writeFileSync(join(dataDir, 'attachments', 'file.txt'), 'changed');

    const result = restoreBackup({ source: backup.path, dataDir, envKey: null });

    expect(result).toMatchObject({ keyStatus: 'ok', secretCount: 1, keyRestored: false });
    expect(secretCount()).toBe(1);
    expect(readFileSync(join(dataDir, 'attachments', 'file.txt'), 'utf8')).toBe('original');
    expect(readFileSync(join(result.previous!, 'attachments', 'file.txt'), 'utf8')).toBe('changed');
    expect(existsSync(join(result.previous!, 'runlane.db'))).toBe(true);
    expect(readFileSync(join(dataDir, 'master.key'), 'utf8')).toBe(keyLine);
    expect(existsSync(join(dataDir, 'repos', 'file.txt'))).toBe(true);
  });

  it('takes a consistent copy while the database is in use', async () => {
    seed();
    const db = database();
    createRepositories(db).secrets.create(seal('second', { version: 1, key }));
    const backup = await createBackup({ dataDir, backupDir, kind: 'manual' });
    db.$client.close();
    const target = join(root, 'other');
    const result = restoreBackup({ source: backup.path, dataDir: target, envKey: null });
    expect(result).toMatchObject({ secretCount: 2, keyStatus: 'missing', previous: null });
  });

  it('includes the key only on request and reports a wrong key', async () => {
    seed();
    const backup = await createBackup({ dataDir, backupDir, kind: 'manual', withKey: true });
    const target = join(root, 'other');
    const restored = restoreBackup({ source: backup.path, dataDir: target, envKey: null });
    expect(restored).toMatchObject({ keyStatus: 'ok', keyRestored: true });

    expect(() =>
      restoreBackup({
        source: backup.path,
        dataDir: target,
        envKey: randomBytes(32).toString('base64'),
        requireKey: true,
      }),
    ).toThrow('Nichts geändert');
    const wrong = restoreBackup({
      source: backup.path,
      dataDir: target,
      envKey: randomBytes(32).toString('base64'),
    });
    expect(wrong).toMatchObject({ keyStatus: 'wrong', keyRestored: false });
  });

  it('refuses while the database is open and changes nothing', async () => {
    seed();
    const backup = await createBackup({ dataDir, backupDir, kind: 'manual' });
    const db = database();
    createRepositories(db).secrets.list();
    expect(() => restoreBackup({ source: backup.path, dataDir, envKey: null })).toThrow(
      /Server stoppen/,
    );
    db.$client.close();
  });

  it('rejects a damaged backup and leaves the data alone', async () => {
    seed();
    const backup = await createBackup({ dataDir, backupDir, kind: 'manual' });
    writeFileSync(join(backup.path, 'runlane.db'), 'garbage'.repeat(100));
    expect(() => restoreBackup({ source: backup.path, dataDir, envKey: null })).toThrow(
      /beschädigt/,
    );
    expect(secretCount()).toBe(1);
  });

  it('runs from the command line and says what happens to the key', async () => {
    seed();
    const log = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const env = { RUNLANE_DATA: dataDir };
    expect(await backupCommand('backup', [], env)).toBe(0);
    expect(log.mock.calls.flat().join('\n')).toContain('master.key ist NICHT enthalten');
    const [backup] = listBackups(backupDir);
    expect(await backupCommand('restore', [backup!.name], env)).toBe(0);
    expect(await backupCommand('restore', [], env)).toBe(1);
  });
});

describe('schedule', () => {
  it('makes one backup a day, keeps seven and leaves manual ones', async () => {
    seed();
    const db = database();
    const run = (day: number, hour = 0) =>
      runScheduledBackup({
        dataDir,
        backupDir,
        client: db.$client,
        now: new Date(Date.UTC(2027, 0, day, hour)),
      });
    await createBackup({ dataDir, backupDir, kind: 'manual', now: new Date(Date.UTC(2026, 0, 1)) });
    for (let day = 1; day <= 9; day++) expect(await run(day)).not.toBeNull();
    expect(await run(9, 23)).toBeNull();
    db.$client.close();

    const backups = listBackups(backupDir);
    expect(backups.filter((b) => b.manifest.kind === 'auto')).toHaveLength(7);
    expect(backups.filter((b) => b.manifest.kind === 'manual')).toHaveLength(1);
    expect(backups.at(-2)!.name).toBe('auto-20270103-000000Z');
  });

  it('backs up on server start', async () => {
    const config = loadConfig({
      RUNLANE_DATA: dataDir,
      RUNLANE_LOG_LEVEL: 'silent',
      RUNLANE_WEB_DIST: 'does-not-exist',
    });
    const db = database();
    const app = await buildApp({ config, db });
    await app.ready();
    await app.close();
    db.$client.close();
    expect(listBackups(backupDir)).toHaveLength(1);
  });
});
