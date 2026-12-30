import { afterEach, beforeEach, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '@runlane/db';
import type { Card } from '@runlane/shared';
import { defaultAutomationPolicy } from '@runlane/shared/automation';
import { buildApp } from '../app.ts';
import { createTestApp, loginOwner } from '../testing/app.ts';
import { inspect } from '../flows/links.ts';
import { pending, reconcile } from '../flows/outbox.ts';
import { authority, scopeHash } from './store.ts';
import { feedbackState, pollFeedback, scheduleFeedback } from './feedback.ts';
import { captureEvidence, importedEvidence } from './source-evidence.ts';
import { sourceGuard } from './sources.ts';

let app: FastifyInstance, dir: string, project: string, connection: string, owner: string;
let revoked = false,
  old = false,
  lose = false;
const writes = new Map<string, number>();
const proofs = new Map<string, unknown>();
const mock: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  const body = String(init?.body ?? '');
  if (url.host === 'api.linear.app') {
    if (body.includes('mutation')) {
      writes.set('linear', (writes.get('linear') ?? 0) + 1);
      return Response.json({
        data: { commentCreate: { success: true, comment: { id: 'proof' } } },
      });
    }
    return Response.json({
      data: {
        issue: {
          id: 'bada0c3d-21ea-4359-8450-4cba2a852c8a',
          identifier: 'ABC-2',
          title: 'Private',
          description: 'Original',
          updatedAt: '1',
          state: { name: 'Done' },
          url: 'https://linear.app/runlane/issue/ABC-2',
        },
      },
    });
  }
  expect(url.host).toBe('acme.atlassian.net');
  const key = /\/issue\/(?:ABC-)?([0-9]+)/.exec(url.pathname)![1]!;
  if (url.pathname.endsWith('/comment')) {
    if (!body)
      return Response.json({
        comments: [{ id: key, properties: proofs.get(key) }],
        startAt: 0,
        total: 1,
      });
    expect(body).not.toContain('Private');
    writes.set(key, (writes.get(key) ?? 0) + 1);
    proofs.set(key, JSON.parse(body).properties);
    if (lose) throw new Error('receipt lost');
    return Response.json({ id: key });
  }
  if (revoked) app.ctx.repos.settings.setValue('automation_paused', true);
  return Response.json({
    id: key,
    key: 'ABC-' + key,
    fields: {
      summary: 'Private',
      updated: old ? '2' : '1',
      status: { name: 'Open' },
      description: null,
    },
  });
};
beforeEach(async () => {
  old = revoked = lose = false;
  proofs.clear();
  writes.clear();
  dir = await mkdtemp(join(tmpdir(), 'source-feedback-'));
  app = await createTestApp({ RUNLANE_DATA: dir, RUNLANE_BACKUP: '0' }, undefined, mock);
  const cookies = await loginOwner(app);
  project = (
    await app.inject({
      method: 'POST',
      url: '/api/projects',
      cookies,
      payload: { name: 'Demo', slug: 'demo' },
    })
  ).json().project.id;
  owner = 'user:' + app.ctx.repos.users.list()[0]!.id;
  connection = app.ctx.connections.create(
    {
      type: 'jira',
      name: 'Jira',
      config: { tenant: 'acme', email: 'test@example.com' },
      secret: 'local-synthetic-test',
    },
    owner,
  ).id;
  app.ctx.repos.automation.policies.create({
    id: project,
    project_id: project,
    activated_by: owner,
    activated_at: new Date().toISOString(),
    policy: { ...defaultAutomationPolicy, version: 1, mode: 'pr', source_feedback: true },
  });
});
afterEach(async () => {
  await app?.close();
  await rm(dir, { recursive: true, force: true });
});

async function imported(key: string) {
  const { ctx } = app;
  const result = await inspect(ctx, owner, { connection, project, key });
  const { ref } = result.apply(result.preview.token);
  return ctx.repos.cards.findByNumber(project, Number(ref.split('-')[1]))!;
}
function done(c: Card) {
  const { ctx } = app;
  const run = ctx.repos.runs.create({
    card_id: c.id,
    status: 'succeeded',
    attempt: 1,
    executor: 'fake',
    prompt: 'Local',
  });
  ctx.repos.automation.create({
    card_id: c.id,
    project_id: project,
    root_id: c.id,
    owner,
    origin: 'user',
    scope_hash: scopeHash(ctx, c, ctx.repos.projects.get(project)!),
    policy_hash: authority(ctx, project),
    intent: {
      card_id: c.id,
      version: 1,
      state: 'done',
      reason: 'pr_ready',
      goal: 'pr',
      run_id: run.id,
      parent_id: null,
      next_at: null,
    },
  });
  scheduleFeedback(ctx, c, run.id);
  return run.id;
}
async function restart(name: string) {
  const config = app.ctx.config;
  const dbfile = join(dir, name + '.db');
  await app.ctx.db.$client.backup(dbfile);
  await app.close();
  const db = openDatabase(dbfile);
  app = await buildApp({ config, db, fetcher: mock });
  app.addHook('onClose', async () => db.$client.close());
}

test('RA14 exact tenant-scoped claims link evidence without merging titles or transferring authority', async () => {
  const original = await imported('ABC-2');
  const { ctx } = app;
  const c = ctx.repos.cards.create({
    title: original.title,
    column_id: original.column_id,
    project_id: project,
    external_ref: { provider: 'sync', type: 'git-files', id: 'file-1' },
  });
  captureEvidence(ctx, c, 'https://other.atlassian.net/browse/ABC-2');
  expect(importedEvidence(ctx, c)).toEqual([]);
  captureEvidence(ctx, c, 'see https://acme.atlassian.net/browse/ABC-2');
  expect(importedEvidence(ctx, c)).toEqual([]);
  captureEvidence(ctx, c, 'https://acme.atlassian.net/browse/ABC-2');
  expect(importedEvidence(ctx, c)).toMatchObject([{ id: original.id, provider: 'jira' }]);
  expect(importedEvidence(ctx, original)).toMatchObject([{ id: c.id, provider: 'git-files' }]);
  done(c);
  expect(sourceGuard(ctx, original)).toBe(false);
  expect(ctx.repos.cards.get(original.id)).toEqual(original);
  captureEvidence(ctx, c, null);
  expect(importedEvidence(ctx, original)).toEqual([]);
});

test('RA16 Linear sends only to its original target. Duplicate polls and echoes send nothing further', async () => {
  connection = app.ctx.connections.create(
    { type: 'linear', name: 'Linear', config: {}, secret: 'local-synthetic-test' },
    owner,
  ).id;
  const c = await imported('ABC-2');
  done(c);
  await Promise.all([pollFeedback(app.ctx), pollFeedback(app.ctx)]);
  expect(writes.get('linear')).toBe(1);
  expect(feedbackState(app.ctx, c)).toMatchObject({ state: 'sent' });
  expect((await imported('ABC-2')).id).toBe(c.id);
  await pollFeedback(app.ctx);
  expect(writes.get('linear')).toBe(1);
});
test('RA16 unknown adapters and connections without an explicit right do not send', async () => {
  const c = await imported('ABC-7');
  const a = app.ctx.repos.automation;
  a.policies.update(project, {
    policy: { ...a.policies.get(project)!.policy, source_feedback: false },
  });
  done(c);
  expect(feedbackState(app.ctx, c)).toMatchObject({ state: 'disabled' });
  expect(
    feedbackState(app.ctx, { ...c, external_ref: { provider: 'zendesk', type: 'issue', id: '8' } }),
  ).toMatchObject({ state: 'unsupported' });
  await pollFeedback(app.ctx);
  expect(writes.size).toBe(0);
});

test('RA41 100 Jira tickets with duplicate closes, restarts before send, dropped receipts, out-of-order reconciliation and echoes', async () => {
  const cards = [];
  for (let i = 1; i <= 100; i++) {
    const c = await imported('ABC-' + i);
    const run = done(c);
    scheduleFeedback(app.ctx, c, run);
    cards.push(c);
  }
  await restart('ready');
  lose = true;
  for (let i = 0; i < 5; i++) await Promise.all([pollFeedback(app.ctx), pollFeedback(app.ctx)]);
  expect(writes.size).toBe(100);
  expect(pending(app.ctx)).toHaveLength(100);
  await restart('lost');
  const list = pending(app.ctx).reverse();
  for (const item of list)
    await reconcile(app.ctx, owner, { operation: item.operation, check: true }, () => {});
  await restart('reconciled');
  await pollFeedback(app.ctx);
  expect(pending(app.ctx)).toHaveLength(0);
  expect([...writes.values()].every((v) => v === 1)).toBe(true);
  expect(cards.every((c) => feedbackState(app.ctx, c)?.state === 'sent')).toBe(true);
  expect(app.ctx.repos.automation.inProject(project)).toHaveLength(100);
}, 120000);

test.each(['outdated', 'revoked'])(
  'RA41 100 %s feedback attempts after restart have zero writes',
  async (mode) => {
    const cards = [];
    for (let i = 1; i <= 100; i++) {
      const c = await imported('ABC-' + i);
      done(c);
      cards.push(c);
    }
    await restart('before');
    old = mode === 'outdated';
    revoked = mode === 'revoked';
    for (let i = 0; i < 5; i++) await pollFeedback(app.ctx);
    await restart('after');
    app.ctx.repos.settings.setValue('automation_paused', false);
    await pollFeedback(app.ctx);
    expect(writes.size).toBe(0);
    expect(cards.every((c) => feedbackState(app.ctx, c)?.state === 'blocked')).toBe(true);
    expect(app.ctx.repos.automation.inProject(project)).toHaveLength(100);
  },
  120000,
);
