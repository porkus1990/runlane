import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, test } from 'vitest';
import { createRepositories, openDatabase } from '@runlane/db';
import { defaultAutomationPolicy } from '@runlane/shared/automation';
import { ROOT } from '../config.ts';
import { createRunHarness } from '../testing/runs.ts';
import { command, savePolicy } from './service.ts';

test('RA37 a real headless service holds the lock, reports low disk and resumes once after abrupt shutdown', async () => {
  const h = await createRunHarness({ RUNLANE_EMBEDDED_RUNNER: '0' });
  const dir = join(h.box.root, 'isolated');
  mkdirSync(dir);
  const dbFile = join(dir, 'runlane.db');
  const s = createServer();
  s.listen(0, '127.0.0.1');
  await once(s, 'listening');
  const addr = s.address();
  if (!addr || typeof addr === 'string') throw Error('Missing local port');
  const port = addr.port;
  s.close();
  await once(s, 'close');
  const start = (disk: string) => {
    const child = spawn(process.execPath, ['apps/server/src/main.ts', 'serve'], {
      cwd: ROOT,
      stdio: 'ignore',
      env: {
        PATH: process.env.PATH,
        NODE_ENV: 'test',
        RUNLANE_HOST: '127.0.0.1',
        RUNLANE_PORT: String(port),
        RUNLANE_DATA: dir,
        RUNLANE_READY_MIN_FREE_MB: disk,
        RUNLANE_READY_MIN_FREE_PERCENT: '1',
        RUNLANE_EMBEDDED_RUNNER: '0',
        RUNLANE_SYNC_PROBE_SECONDS: '0',
        RUNLANE_BACKUP: '0',
        RUNLANE_MASTER_KEY: h.app.ctx.config.masterKey ?? '',
        RUNLANE_LOG_LEVEL: 'silent',
      },
    });
    const exit = once(child, 'exit');
    return { child, exit };
  };
  let processUnderTest: ReturnType<typeof start> | undefined;
  const probe = async () => {
    for (let i = 0; i < 600; i++) {
      if (processUnderTest?.child.exitCode !== null) throw Error('Service stopped');
      const r = await fetch('http://127.0.0.1:' + port + '/ready', {
        signal: AbortSignal.timeout(2000),
      }).catch(() => null);
      if (r) {
        await r.text();
        return r.status;
      }
      await delay(100);
    }
    throw Error('Readiness timeout');
  };
  try {
    const { ctx } = h.app;
    const owner = 'user:' + ctx.repos.users.list()[0]!.id;
    const card = await h.card({ kind: 'research' });
    savePolicy(ctx, ctx.repos.projects.get(card.project_id)!, owner, {
      ...defaultAutomationPolicy,
      mode: 'pr',
      pickup: false,
    });
    command(ctx, card.id, owner, {
      action: 'start',
      operation_id: 'headless',
      version: 0,
      policy_version: 1,
      updated_at: card.updated_at,
    });
    await ctx.db.$client.backup(dbFile);
    processUnderTest = start('10000000');
    expect(await probe()).toBe(503);
    const other = start('1');
    try {
      expect((await other.exit)[0]).toBe(1);
    } finally {
      other.child.kill();
    }
    const inspect = () => {
      const db = openDatabase(dbFile);
      try {
        const repos = createRepositories(db);
        return {
          runs: repos.runs.listByCard(card.id).map((r) => r.id),
          intent: repos.automation.byCard(card.id)?.intent,
        };
      } finally {
        db.$client.close();
      }
    };
    const before = inspect();
    expect(before.runs).toHaveLength(1);
    processUnderTest.child.kill('SIGKILL');
    await processUnderTest.exit;
    processUnderTest = start('1');
    expect(await probe()).toBe(200);
    // The service is ready before the automation made its first round. Disconnected computers can
    // recover without a browser session.
    await expect.poll(() => inspect().intent?.reason, { timeout: 30000 }).toBe('offline');
    const after = inspect();
    expect(after.runs).toEqual(before.runs);
    expect(after.intent?.run_id).toBe(before.runs[0]);
  } finally {
    processUnderTest?.child.kill('SIGTERM');
    await processUnderTest?.exit;
    await h.close();
  }
}, 180000);
