import type { FastifyInstance } from 'fastify';
import type { ServerEvent } from '@werkbank/shared';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { addComment } from '../board/cards.ts';
import { createTestApp, loginOwner } from '../testing/app.ts';
import { DELIVERY_JOB, deliveryHistory, deliveryWorker, signWebhook } from './webhooks.ts';

let app: FastifyInstance;
let cookies: Record<string, string>;
let project: { id: string };
let sent: { url: string; headers: Headers; body: string }[];
let responseCode: number;

beforeEach(async () => {
  sent = [];
  responseCode = 503;
  app = await createTestApp({}, undefined, async (url, init) => {
    sent.push({ url: String(url), headers: new Headers(init?.headers), body: String(init?.body) });
    return new Response(null, { status: responseCode });
  });
  cookies = await loginOwner(app);
  project = (
    await app.inject({
      method: 'POST',
      url: '/api/projects',
      cookies,
      payload: { slug: 'pilot', name: 'Pilot' },
    })
  ).json().project;
});
afterEach(() => app.close());

async function endpoint(payload: object) {
  const response = await app.inject({
    method: 'POST',
    url: '/api/automation/webhooks',
    cookies,
    payload,
  });
  expect(response.statusCode, response.body).toBe(201);
  return response.json<{ endpoint: { id: string; url?: string }; secret: string }>();
}

const draft = {
  version: 1,
  type: 'draft.requested',
  id: 'n8n:847',
  title: 'Rückruf',
  body: 'Bitte prüfen.',
};

test('incoming raw signature, freshness, concurrency, and conflicting duplicate IDs', async () => {
  const hook = await endpoint({ direction: 'inbound', project_id: project.id });
  const url = new URL(hook.endpoint.url!).pathname;
  const body = JSON.stringify(draft, null, 2);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const send = (payload: string, signature: string, time = timestamp) =>
    app.inject({
      method: 'POST',
      url,
      payload,
      headers: {
        'content-type': 'application/json',
        'x-runlane-timestamp': time,
        'x-runlane-signature': signature,
      },
    });
  const old = String(Number(timestamp) - 301);
  expect((await send(body, signWebhook(hook.secret, old, body), old)).statusCode).toBe(401);
  expect(
    (await send(body, signWebhook(hook.secret, timestamp, JSON.stringify(draft)))).statusCode,
  ).toBe(401);
  const want = signWebhook(hook.secret, timestamp, body);
  const pair = await Promise.all([send(body, want), send(body, want)]);
  for (const response of pair) expect(response.statusCode, response.body).toBe(202);
  expect(pair.map((response) => response.json().duplicate).sort()).toEqual([false, true]);
  expect(pair[0]!.json().card_id).toBe(pair[1]!.json().card_id);
  expect(app.ctx.repos.cards.listByProject(project.id)).toHaveLength(1);
  expect(app.ctx.repos.runs.list()).toEqual([]);
  expect(app.ctx.repos.jobs.list()).toEqual([]);
  const changed = JSON.stringify({ ...draft, title: 'Anders' });
  expect((await send(changed, signWebhook(hook.secret, timestamp, changed))).statusCode).toBe(409);
  expect((await app.inject({ url: '/api/automation/webhooks' })).statusCode).toBe(401);
  const listed = await app.inject({ url: '/api/connections', cookies });
  expect(listed.body).not.toContain(hook.secret);
  expect(
    listed.json().connections.find((candidate: { id: string }) => candidate.id === hook.endpoint.id)
      .secret_hint,
  ).toBeNull();
  expect(
    app.ctx.repos.auditLog.list().filter((entry) => entry.action === 'automation-webhook.received'),
  ).toHaveLength(1);
});

test('durable signed outbound attempts, stable IDs, bounded automatic retries and replay', async () => {
  const connect = app.ctx.connections.create(
    { type: 'n8n', name: 'Pilot', config: { tenant: 'pilot' }, secret: 'mock-n8n-api-key' },
    'system',
  );
  app.ctx.repos.connections.update(connect.id, { status: 'ok' });
  const hook = await endpoint({
    direction: 'outbound',
    project_id: project.id,
    connection_id: connect.id,
    path: '/webhook/receive',
    events: ['question.requested', 'run.failed', 'review.requested'],
  });
  const backlog = app.ctx.repos.columns
    .listByProject(project.id)
    .find((col) => col.role === 'backlog')!;
  const card = app.ctx.repos.cards.create({
    project_id: project.id,
    column_id: backlog.id,
    title: 'Intern',
  });
  addComment(app.ctx, card.id, { kind: 'question', body: 'Private question details' }, 'agent:1');
  const run = { id: 'run-1', card_id: card.id, status: 'failed' };
  const failed: ServerEvent = { type: 'run.updated', project_id: project.id, data: { run } };
  app.ctx.events.publish(failed);
  app.ctx.events.publish(failed);
  app.ctx.events.publish({
    type: 'git.pull_request_opened',
    project_id: project.id,
    data: { card_id: card.id, url: 'https://github.com/pilot/app/pull/42', run_id: 'run-2' },
  });
  expect(deliveryHistory(app.ctx)).toHaveLength(3);
  for (let attempt = 1; attempt <= 5; attempt++) {
    const jobs = app.ctx.repos.jobs.listByType(DELIVERY_JOB);
    // A new worker only has the persisted job and lease state.
    await deliveryWorker(app.ctx).tick(Math.max(...jobs.map((job) => Date.parse(job.run_at))));
  }
  expect(sent).toHaveLength(15);
  expect(
    deliveryHistory(app.ctx).every(({ state, attempts }) => state === 'failed' && attempts === 5),
  ).toBe(true);
  const items = sent.map((request) => JSON.parse(request.body));
  expect(new Set(items.map(({ type }) => type))).toEqual(
    new Set(['question.requested', 'run.failed', 'review.requested']),
  );
  expect(new Set(items.map(({ id }) => id)).size).toBe(3);
  for (const { url, headers, body } of sent) {
    expect(url).toBe('https://pilot.app.n8n.cloud/webhook/receive');
    expect(headers.get('X-Runlane-Signature')).toBe(
      signWebhook(hook.secret, headers.get('X-Runlane-Timestamp')!, body),
    );
    expect(headers.get('X-Runlane-Event-Id')).toBe(JSON.parse(body).id);
    expect(headers.has('X-N8N-API-KEY')).toBe(false);
    expect(body).not.toContain('Private question details');
  }
  responseCode = 204;
  const [delivery] = deliveryHistory(app.ctx);
  const retry = await app.inject({
    method: 'POST',
    url: `/api/automation/webhook-deliveries/${delivery!.id}/retry`,
    cookies,
  });
  expect(retry.statusCode, retry.body).toBe(202);
  await expect
    .poll(() => deliveryHistory(app.ctx).find((entry) => entry.id === delivery!.id)?.state)
    .toBe('delivered');
  expect(JSON.parse(sent.at(-1)!.body).id).toBe(delivery!.event.id);
  expect(
    app.ctx.repos.auditLog.list().filter((entry) => entry.action === 'automation-webhook.delivery'),
  ).toHaveLength(16);
});
