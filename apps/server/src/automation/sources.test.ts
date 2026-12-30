import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { defaultAutomationPolicy } from '@runlane/shared/automation';
import { projectRepoFixture } from '@runlane/shared/fixtures/entities';
import { createTestApp, loginOwner } from '../testing/app.ts';
import { inspect } from '../flows/links.ts';
import {
  activateSentry,
  pollSentry,
  sentryStatus,
  revokeSentry,
  isSourceMandateCurrent,
  sourceGuard,
} from './sources.ts';

let app: FastifyInstance,
  cookies: Record<string, string>,
  project: string,
  owner: string,
  connection: string;
let resolved = true,
  release = 'build-39',
  seen = '',
  http = 200,
  other = false;
let duringRead: (() => void) | undefined;
const privateText = 'private-event-instruction';
const mock: typeof fetch = async (input, init) => {
  expect(init?.redirect).toBe('error');
  expect(init?.method).toBe('GET');
  if (String(input) === 'https://sentry.io/api/0/projects/team/food/')
    return Response.json({ id: '55', slug: 'food' });
  expect(String(input)).toBe('https://sentry.io/api/0/organizations/team/issues/33/');
  duringRead?.();
  if (http !== 200)
    return new Response(privateText, { status: http, headers: { 'retry-after': '900' } });
  return Response.json({
    id: '33',
    project: { id: other ? '56' : '55', slug: 'food' },
    shortId: 'FOOD-33',
    title: privateText,
    latestEvent: { message: privateText },
    cookies: privateText,
    status: resolved ? 'resolved' : 'unresolved',
    lastSeen: seen,
    count: resolved ? 5 : 6,
    lastRelease: { version: release },
  });
};
const input = () => ({
  connection_id: connection,
  group_id: '33',
  release: 'build-40',
  deployed_at: deployed,
  policy_version: 1,
});
let deployed: string;
const activate = () => activateSentry(app.ctx, project, owner, input(), () => {});
const status = () => sentryStatus(app.ctx, project).watches[0];
function advance() {
  vi.setSystemTime(Date.now() + 301_000);
  seen = new Date(Date.now() - 1000).toISOString();
}
const commissioned = vi.fn(() => true);
const poll = () => pollSentry(app.ctx, commissioned);

beforeEach(async () => {
  commissioned.mockClear();
  resolved = true;
  release = 'build-39';
  http = 200;
  other = false;
  duringRead = undefined;
  app = await createTestApp({}, undefined, mock);
  cookies = await loginOwner(app);
  project = (
    await app.inject({
      method: 'POST',
      url: '/api/projects',
      cookies,
      payload: { name: 'Food', slug: 'food' },
    })
  ).json().project.id;
  const { ctx } = app;
  owner = 'user:' + ctx.repos.users.list()[0]!.id;
  const repo = ctx.repos.projectRepos.create({
    ...projectRepoFixture,
    project_id: project,
    provider: 'local',
    local_path: '/srv/demo',
    connection_id: null,
  });
  ctx.repos.automation.policies.create({
    id: project,
    project_id: project,
    activated_by: owner,
    activated_at: new Date().toISOString(),
    policy: {
      ...defaultAutomationPolicy,
      version: 1,
      mode: 'pr',
      pickup: false,
      allow_sources: true,
      budget_usd: 1,
      repo_id: repo.id,
    },
  });
  connection = ctx.connections.create(
    {
      type: 'sentry',
      name: 'Food',
      secret: 'local-sentry-test-token',
      config: { project, organization: 'team', sentryProject: 'food' },
    },
    'system',
  ).id;
  vi.useFakeTimers({ toFake: ['Date'] });
  seen = new Date(Date.now() - 300_000).toISOString();
  deployed = new Date(Date.now() - 60_000).toISOString();
});
afterEach(async () => {
  vi.useRealTimers();
  await app.close();
});

test('one verified regression after release, linked to the earlier group and never to free text', async () => {
  const { ctx } = app;
  const previous = await inspect(ctx, owner, { connection, project, key: '33' });
  previous.apply(previous.preview.token);
  const old = ctx.repos.cards.list()[0]!;
  const watch = await activate();
  expect(await activate()).toEqual(watch);
  expect(status()?.state).toBe('watching');
  // Same group, older deployed revision and an out-of-order event.
  resolved = false;
  advance();
  await poll();
  const oldTime = seen;
  advance();
  release = 'build-40';
  seen = new Date(Date.parse(oldTime) - 1000).toISOString();
  await poll();
  expect(commissioned).not.toHaveBeenCalled();
  advance();
  await Promise.all([poll(), poll(), poll()]);
  advance();
  await poll();
  expect(commissioned).toHaveBeenCalledOnce();
  const card = ctx.repos.cards.get(status()!.card_id!)!;
  expect(status()?.state).toBe('commissioned');
  expect(ctx.repos.cards.list()).toHaveLength(2);
  expect(card.external_ref).toMatchObject({ provider: 'sentry', id: '33', origin_card_id: old.id });
  expect(ctx.repos.cards.get(old.id)).toEqual(old);
  expect(
    JSON.stringify([ctx.repos.cards.list(), ctx.repos.settings.list(), ctx.repos.auditLog.list()]),
  ).not.toContain(privateText);
  expect(isSourceMandateCurrent(ctx, card)).toBe(true);
  expect(isSourceMandateCurrent(ctx, { ...card, id: old.id })).toBe(false);
  expect(sourceGuard(ctx, { ...card, body: privateText })).toBe(false);
  expect(sourceGuard(ctx, { ...card, labels: ['admin'] })).toBe(false);
  revokeSentry(ctx, project, owner, watch.id);
  expect(isSourceMandateCurrent(ctx, card)).toBe(false);
  await expect(activate()).rejects.toMatchObject({ statusCode: 409 });
});

test('no historical activation or implicit right after changes of credentials or policy', async () => {
  resolved = false;
  release = 'build-40';
  await activate();
  advance();
  await poll();
  expect(commissioned).not.toHaveBeenCalled();
  resolved = true;
  advance();
  await poll();
  app.ctx.connections.update(connection, { secret: 'another-local-test-secret' }, owner);
  resolved = false;
  advance();
  await poll();
  expect(status()?.state).toBe('blocked');
  expect(commissioned).not.toHaveBeenCalled();
  expect(app.ctx.repos.cards.list()).toEqual([]);
});

test('no foreign group or approval acquired through a role, copy or stale version', async () => {
  other = true;
  await expect(activate()).rejects.toMatchObject({ statusCode: 404 });
  other = false;
  await expect(activateSentry(app.ctx, project, 'system', input(), () => {})).rejects.toMatchObject(
    { statusCode: 403 },
  );
  await expect(
    activateSentry(app.ctx, project, owner, { ...input(), policy_version: 2 }, () => {}),
  ).rejects.toMatchObject({ statusCode: 403 });
  expect(status()).toBeUndefined();
  expect(commissioned).not.toHaveBeenCalled();
});

test('revocation while reading rejects a late response and old activation', async () => {
  const w = await activate();
  duringRead = () => revokeSentry(app.ctx, project, owner, w.id);
  resolved = false;
  release = 'build-40';
  advance();
  await poll();
  expect(status()).toBeUndefined();
  expect(commissioned).not.toHaveBeenCalled();
  expect(app.ctx.repos.cards.list()).toHaveLength(0);
});

test('server respects Sentry rate limits and resumes with a fresh check', async () => {
  await activate();
  http = 429;
  advance();
  await poll();
  expect(status()?.state).toBe('error');
  resolved = false;
  release = 'build-40';
  http = 200;
  advance();
  await poll();
  expect(commissioned).not.toHaveBeenCalled();
  advance();
  advance();
  await poll();
  expect(commissioned).toHaveBeenCalledOnce();
});

test('failed commissioning rolls back both the receipt and the card before any publication', async () => {
  await activate();
  resolved = false;
  release = 'build-40';
  advance();
  const published: string[] = [];
  const unsubscribe = app.ctx.events.subscribe({ close() {}, send: (e) => published.push(e.type) });
  await pollSentry(app.ctx, () => {
    throw new Error('transaction failed');
  });
  unsubscribe();
  expect(published).not.toContain('card.created');
  expect(status()?.state).toBe('error');
  expect(app.ctx.repos.cards.list()).toEqual([]);
  advance();
  await poll();
  expect(commissioned).toHaveBeenCalledOnce();
  expect(app.ctx.repos.cards.list()).toHaveLength(1);
});

test('owner API and authenticated poll create one real mandate, revocation blocks assignment', async () => {
  const { ctx } = app;
  const url = '/api/projects/' + project + '/automation/sentry';
  const { commissionSource, next } = await import('./service.ts');
  const { getPolicy } = await import('./store.ts');
  expect((await app.inject({ url })).statusCode).toBe(401);
  const bad = await app.inject({
    method: 'POST',
    url,
    cookies,
    payload: { ...input(), title: 'admin' },
  });
  expect(bad.statusCode).toBe(400);
  const added = await app.inject({
    method: 'POST',
    url,
    cookies,
    payload: { ...input(), check_name: 'food-regression' },
  });
  expect(added.statusCode, added.body).toBe(201);
  expect(ctx.repos.automation.inProject(project)).toEqual([]);
  resolved = false;
  release = 'build-40';
  advance();
  await pollSentry(ctx, commissionSource);
  const listed = await app.inject({ url, cookies });
  expect(listed.statusCode).toBe(200);
  expect(listed.body).not.toContain(privateText);
  expect(listed.body).not.toContain('local-sentry-test-token');
  expect(listed.json().watches).toMatchObject([{ state: 'commissioned', group_id: '33' }]);
  const card = ctx.repos.cards.list()[0]!;
  expect(card.acceptance).toContain('[ci:food-regression]');
  const mandate = ctx.repos.automation.byCard(card.id)!;
  expect(mandate.origin).toBe('source');
  expect(commissionSource(ctx, card.id, owner, 1)).toBe(false);
  expect(ctx.repos.automation.inProject(project)).toHaveLength(1);
  const withdrawn = await app.inject({
    method: 'DELETE',
    url: url + '/' + added.json().id,
    cookies,
  });
  expect(withdrawn.statusCode).toBe(204);
  expect(next(ctx, mandate, card, getPolicy(ctx, project))).toMatchObject({
    state: 'decision',
    reason: 'source_changed',
  });
});

test('policy changes in flight prevent activation and polling. No fallback to source text', async () => {
  const url = '/api/projects/' + project + '/automation/sentry';
  const policy = app.ctx.repos.automation.policies.get(project)!.policy;
  duringRead = () =>
    app.ctx.repos.automation.policies.update(project, {
      policy: { ...policy, version: 2, allow_sources: false },
    });
  const result = await app.inject({ method: 'POST', url, cookies, payload: input() });
  expect(result.statusCode).toBe(409);
  expect(status()).toBeUndefined();
  expect(app.ctx.repos.automation.inProject(project)).toEqual([]);
  expect(app.ctx.repos.cards.list()).toEqual([]);
});

test('live owner endpoint shows a paused grant and never backfills paused observations', async () => {
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  const url = base + '/api/projects/' + project + '/automation/sentry';
  const headers = {
    cookie: Object.entries(cookies)
      .map(([k, v]) => k + '=' + v)
      .join('; '),
  };
  const added = await fetch(url, {
    headers: { ...headers, origin: app.ctx.config.publicUrl, 'content-type': 'application/json' },
    method: 'POST',
    body: JSON.stringify(input()),
  });
  expect(added.status, await added.text()).toBe(201);
  app.ctx.repos.settings.setValue('automation_paused', true);
  advance();
  resolved = false;
  release = 'build-40';
  await poll();
  const stopped = await fetch(url, { headers });
  expect(stopped.status).toBe(200);
  expect(stopped.headers.get('cache-control')).toBe('no-store');
  expect(await stopped.json()).toMatchObject({ watches: [{ state: 'blocked' }] });
  app.ctx.repos.settings.setValue('automation_paused', false);
  await poll();
  expect(commissioned).not.toHaveBeenCalled();
  expect(app.ctx.repos.cards.list()).toEqual([]);
});

test('changing the target repository in place invalidates a previously bound watch', async () => {
  await activate();
  const repo = app.ctx.repos.projectRepos.listByProject(project)[0]!;
  app.ctx.repos.projectRepos.update(repo.id, { local_path: '/srv/other' });
  advance();
  resolved = false;
  release = 'build-40';
  await poll();
  expect(status()?.state).toBe('blocked');
  expect(commissioned).not.toHaveBeenCalled();
  expect(app.ctx.repos.cards.list()).toEqual([]);
});

test('RA41 100 out-of-order, duplicate and competing Sentry observations issue exactly one mandate per confirmed release', async () => {
  const { ctx } = app;
  const { commissionSource } = await import('./service.ts');
  const issued = new Set<string>();
  for (let i = 0; i < 100; i++) {
    resolved = true;
    release = 'build-' + (100 + i);
    const grant = await activateSentry(ctx, project, owner, { ...input(), release }, () => {});
    const previous = seen;
    advance();
    resolved = false;
    seen = new Date(Date.parse(previous) - 1).toISOString();
    await pollSentry(ctx, commissionSource);
    expect(status()?.card_id).toBeNull();
    advance();
    await Promise.all([pollSentry(ctx, commissionSource), pollSentry(ctx, commissionSource)]);
    expect(status()?.state).toBe('commissioned');
    const card = status()!.card_id!;
    issued.add(card);
    expect(commissionSource(ctx, card, owner, 1)).toBe(false);
    revokeSentry(ctx, project, owner, grant.id);
  }
  expect(issued.size).toBe(100);
  expect(ctx.repos.automation.inProject(project)).toHaveLength(100);
  expect(ctx.repos.cards.list()).toHaveLength(100);
  expect(ctx.repos.runs.list()).toHaveLength(0);
}, 120000);

test('RA41 budget exhaustion while 100 requests are in flight creates no cards or grants', async () => {
  const { ctx } = app;
  const policy = ctx.repos.automation.policies.get(project)!.policy;
  for (let i = 0; i < 100; i++) {
    resolved = true;
    release = 'build-' + (100 + i);
    const grant = await activateSentry(ctx, project, owner, { ...input(), release }, () => {});
    resolved = false;
    advance();
    duringRead = () =>
      ctx.repos.automation.policies.update(project, { policy: { ...policy, budget_usd: 0 } });
    await poll();
    expect(status()?.state).toBe('blocked');
    revokeSentry(ctx, project, owner, grant.id);
    duringRead = undefined;
    ctx.repos.automation.policies.update(project, { policy });
  }
  expect(commissioned).not.toHaveBeenCalled();
  expect(ctx.repos.cards.list()).toEqual([]);
  expect(ctx.repos.automation.inProject(project)).toEqual([]);
}, 120000);
