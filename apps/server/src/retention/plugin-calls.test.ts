import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '../testing/app.ts';
import { callLogDir, removeRunCallLogs } from './plugin-calls.ts';
import { createRetention } from './service.ts';

const dataDir = mkdtempSync(join(tmpdir(), 'rl-calls-'));
let app: FastifyInstance;
afterEach(async () => {
  await app.close();
  rmSync(dataDir, { recursive: true, force: true });
});

test('plugin call logs expire after 30 days, go with their run and are owner only', async () => {
  app = await createTestApp({ RUNLANE_DATA: dataDir });
  await app.ready();
  const { repos } = app.ctx;
  const project = repos.projects.create({ slug: 'p', name: 'p', sort: 'a' });
  const column = repos.columns.create({
    project_id: project.id,
    name: 'T',
    role: 'todo',
    sort: 'a',
  });
  const card = repos.cards.create({ project_id: project.id, column_id: column.id, title: 'T' });
  const run = (attempt: number) =>
    repos.runs.create({ card_id: card.id, attempt, executor: 'fake', prompt: 'p' }).id;
  const [old, fresh, doomed] = [run(1), run(2), run(3)];
  const dir = callLogDir(dataDir);
  mkdirSync(dir, { recursive: true });
  const file = (id: string) => join(dir, `${id}.jsonl`);
  for (const id of [old, fresh, doomed, 'gone']) {
    writeFileSync(file(id), '{}\n');
    chmodSync(file(id), 0o644);
  }
  const past = new Date(Date.now() - 31 * 86_400_000);
  utimesSync(file(old), past, past);

  const retention = createRetention(app.ctx, { log: app.log });
  expect(retention.preview().plugin_call_files).toBe(2);
  expect((await retention.run()).plugin_call_files).toBe(2);
  expect(existsSync(file(old))).toBe(false);
  expect(existsSync(file('gone'))).toBe(false);
  expect(statSync(file(fresh)).mode & 0o777).toBe(0o600);

  expect(removeRunCallLogs(dataDir, [doomed])).toBe(1);
  expect(existsSync(file(doomed))).toBe(false);
  expect(existsSync(file(fresh))).toBe(true);
});
