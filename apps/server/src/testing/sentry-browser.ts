/** Isolated browser fixture. Neither a test-only API nor a mock is added to the live server. */
import { projectRepoFixture } from '@runlane/shared/fixtures/entities';
import { defaultAutomationPolicy } from '@runlane/shared/automation';
import { createTestApp, loginOwner } from './app.ts';
import { commissionSource } from '../automation/service.ts';
import { pollSentry } from '../automation/sources.ts';

let regression = false;
const local: typeof fetch = async (input, init) => {
  if (init?.method !== 'GET') throw new Error('Unexpected provider write');
  if (String(input) === 'https://sentry.io/api/0/projects/team/food/')
    return Response.json({ id: '55', slug: 'food' });
  if (String(input) !== 'https://sentry.io/api/0/organizations/team/issues/33/')
    throw new Error('Unknown provider route');
  return Response.json({
    id: '33',
    project: { id: '55', slug: 'food' },
    shortId: 'FOOD-33',
    title: 'Private Sentry content',
    status: regression ? 'unresolved' : 'resolved',
    lastSeen: new Date(Date.now() - (regression ? 0 : 3600_000)).toISOString(),
    count: regression ? 6 : 5,
    lastRelease: { version: regression ? 'build-40' : 'build-39' },
  });
};

if (!process.send) throw new Error('Requires test IPC');
const app = await createTestApp(
  {
    RUNLANE_EMBEDDED_RUNNER: '0',
    RUNLANE_FAKE_EXECUTOR: '1',
    RUNLANE_WEB_DIST: process.env['E2E_WEB_DIST'] ?? 'apps/web/dist',
  },
  undefined,
  local,
);
const cookies = await loginOwner(app);
const created = await app.inject({
  method: 'POST',
  url: '/api/projects',
  cookies,
  payload: { name: 'Food', slug: 'food' },
});
if (created.statusCode !== 201) throw new Error(created.body);
const project = created.json().project.id;
const { ctx } = app;
const repo = ctx.repos.projectRepos.create({
  ...projectRepoFixture,
  project_id: project,
  provider: 'local',
  connection_id: null,
  local_path: '/srv/demo',
});
const rule = await app.inject({
  method: 'PUT',
  url: '/api/projects/' + project + '/automation',
  cookies,
  payload: {
    ...defaultAutomationPolicy,
    mode: 'pr',
    executor: 'fake',
    repo_id: repo.id,
    budget_usd: 2,
    allow_sources: true,
  },
});
if (rule.statusCode !== 200) throw new Error(rule.body);
ctx.connections.create(
  {
    type: 'sentry',
    name: 'Food',
    secret: 'local-sentry-test-token',
    config: { project, organization: 'team', sentryProject: 'food' },
  },
  'system',
);
const url = await app.listen({ host: '127.0.0.1', port: 0 });
process.on('disconnect', () => void app.close());
process.on('message', async (message) => {
  if (message !== 'regression') return;
  regression = true;
  // Advance the polling deadline only. The real source, policy and order logic decide.
  await pollSentry(ctx, commissionSource, undefined, Date.now() + 301_000);
  await pollSentry(ctx, commissionSource, undefined, Date.now() + 602_000);
  process.send?.({ orders: ctx.repos.automation.inProject(project).map((m) => m.origin) });
});
process.send({ url, cookies });
