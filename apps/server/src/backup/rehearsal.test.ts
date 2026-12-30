import { randomBytes } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { databasePathIn, openDatabase } from '@runlane/db';
import { createFakeExecutor } from '@runlane/runner-core';
import { createSandbox } from '@runlane/runner-core/testing/git';
import { expect, test } from 'vitest';
import { buildApp } from '../app.ts';
import { hashToken, randomToken } from '../auth/tokens.ts';
import { loadConfig } from '../config.ts';
import { startEmbeddedRunner } from '../runners/embedded.ts';
import { reserveExternal, unresolved } from '../runs/external.ts';
import { runService } from '../runs/service.ts';
import { loginOwner, OWNER, withBrowserOrigin } from '../testing/app.ts';
import { createBackup } from './create.ts';
import { recoveryReport, confirmRecovery } from './recovery.ts';
import { restoreBackup } from './restore.ts';

test('a cold restore retains pending effects and can resume work from a separately restored repository', async ({
  onTestFinished,
}) => {
  const box = createSandbox();
  onTestFinished(() => box.remove());
  const dataDir = join(box.root, 'source');
  mkdirSync(dataDir);
  const key = randomBytes(32).toString('base64');
  const start = async (dir: string) => {
    const config = loadConfig({
      RUNLANE_DATA: dir,
      RUNLANE_LOG_LEVEL: 'silent',
      RUNLANE_MASTER_KEY: key,
      RUNLANE_METRICS_TOKEN: 'x'.repeat(32),
      RUNLANE_OWNER_EMAIL: OWNER.email,
      RUNLANE_OWNER_PASSWORD: OWNER.password,
      RUNLANE_BACKUP: '0',
      RUNLANE_WEB_DIST: 'does-not-exist',
    });
    const db = openDatabase(databasePathIn(dir));
    const app = await buildApp({ config, db });
    app.addHook('onClose', async () => db.$client.close());
    withBrowserOrigin(app, config.publicUrl);
    await app.ready();
    return app;
  };
  const src = await start(dataDir);
  const cookies = await loginOwner(src);
  const post = async (url: string, payload: object) => {
    const r = await src.inject({ method: 'POST', url: '/api/' + url, cookies, payload });
    expect(r.statusCode, r.body).toBeLessThan(300);
    return r.json();
  };
  const { project, columns } = await post('projects', { slug: 'demo', name: 'Demo' });
  await post('projects/demo/repos', { provider: 'local', name: 'demo', local_path: box.remote });
  const createCard = async (title: string) =>
    (
      await post('projects/demo/cards', {
        title,
        column_id: columns[0].id,
        body: 'Tu was.',
        agent_config: { executor: 'fake' },
      })
    ).card.id as string;
  const id = await createCard('Erneut prüfen');
  const secret = 'github_pat_' + 'fakeToken'.repeat(5) + 'ab12';
  const conn = src.ctx.connections.create(
    { type: 'github', name: 'Test', config: {}, secret },
    'system',
  );
  const token = src.ctx.repos.apiTokens.create({
    name: 'Test Linux',
    project_id: project.id,
    hash: hashToken(randomToken()),
    scopes: ['runner'],
    expires_at: null,
  });
  const host = src.ctx.repos.runners.create({
    name: 'one',
    kind: 'remote',
    token_id: token.id,
    capabilities: { executors: ['fake'], os: 'linux', tools: [], labels: [] },
    limits: { max_parallel: 1, resources: {} },
  });
  const original = runService(src.ctx);
  const run = original.enqueue(id, { actor: 'system' });
  await original.claim(host);
  reserveExternal(src.ctx, run.id, 'calendar.send', 'test');
  await original.runnerLost(host.id);
  const [pending] = unresolved(src.ctx.repos.cardEvents.listByCard(id));
  mkdirSync(join(dataDir, 'attachments'), { recursive: true });
  writeFileSync(join(dataDir, 'attachments', 'sample.txt'), 'original');
  const backup = await createBackup({
    dataDir,
    backupDir: join(box.root, 'snapshots'),
    client: src.ctx.db.$client,
    kind: 'manual',
  });
  const later = await createCard('Nach der Sicherung');
  await src.close();
  const repoCopy = join(box.root, 'git-snapshot');
  renameSync(box.remote, repoCopy);
  const target = join(box.root, 'new-instance');
  const t0 = performance.now();
  restoreBackup({ source: backup.path, dataDir: target, envKey: key, requireKey: true });
  cpSync(repoCopy, box.remote, { recursive: true });
  const recovered = openDatabase(databasePathIn(target));
  try {
    const config = loadConfig({ RUNLANE_DATA: target, RUNLANE_MASTER_KEY: key });
    await expect(buildApp({ config, db: recovered })).rejects.toThrow('Wiederherstellung gesperrt');
    const report = recoveryReport(recovered);
    expect(report.items).toContainEqual(expect.objectContaining({ id: 'external:' + pending!.id }));
    expect(() => confirmRecovery(recovered, config, report)).toThrow();
    const confirmed = {
      ...report,
      checked_through: 'synthetic-log-100',
      items: report.items.map((item) => ({
        ...item,
        outcome: 'withhold',
        reference: 'fixture-0001',
      })),
    };
    expect(() => confirmRecovery(recovered, config, { ...confirmed, items: [] })).toThrow();
    expect(() =>
      confirmRecovery(recovered, { dataDir: target, masterKey: null }, confirmed),
    ).toThrow();
    confirmRecovery(recovered, config, confirmed);
    expect(() => confirmRecovery(recovered, config, confirmed)).toThrow();
  } finally {
    recovered.$client.close();
  }
  const dest = await start(target);
  onTestFinished(async () => dest.close());
  const url = '/api/cards/' + id;
  expect((await dest.inject({ method: 'GET', url })).statusCode).toBe(401);
  const restored = await loginOwner(dest);
  const loginMs = Math.round(performance.now() - t0);
  expect(readFileSync(join(target, 'attachments', 'sample.txt'), 'utf8')).toBe('original');
  expect(dest.ctx.repos.cards.get(later)).toBeFalsy();
  expect(dest.ctx.connections.getSecret(conn.id, { actor: 'system', purpose: 'git.push' })).toBe(
    secret,
  );
  const metrics = await dest.inject({
    url: '/metrics',
    headers: { authorization: 'Bearer ' + 'x'.repeat(32) },
  });
  expect(metrics.body).toContain('runlane_runs_lost_last_hour 1');
  expect(metrics.body).not.toContain(id);
  const item = await dest.inject({ method: 'GET', url, cookies: restored });
  expect(item.json().external_pending[0].id).toBe(pending!.id);
  const service = runService(dest.ctx);
  expect(() => service.retry(run.id, 'system')).toThrow();
  const response = await dest.inject({
    method: 'POST',
    url: url + '/resolve-external',
    cookies: restored,
    payload: {
      operation_id: pending!.id,
      performed: false,
      reason: 'Synthetic action was not sent',
    },
  });
  expect(response.statusCode).toBe(204);
  const agent = await startEmbeddedRunner(dest, {
    executors: [createFakeExecutor()],
    log: () => {},
    heartbeatMs: 30,
  });
  try {
    const next = service.retry(run.id, 'system');
    await expect
      .poll(() => dest.ctx.repos.runs.get(next.id)?.status, { timeout: 10000 })
      .toBe('succeeded');
    console.info('Recovery rehearsal (ms)', {
      loginMs,
      completedMs: Math.round(performance.now() - t0),
    });
  } finally {
    await agent.stop();
  }
}, 45_000);
