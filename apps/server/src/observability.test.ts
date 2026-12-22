import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp, loginOwner } from './testing/app.ts';
import { hashToken } from './auth/tokens.ts';

const project = '01J00000000000000000000001';
const foreignProject = '01J00000000000000000000002';
const column = '01J00000000000000000000003';
const scrape = 'test-scrape-credential-only';
const contactToken = 'test-contact-credential-only';
const promToken = 'test-prometheus-credential-only';
const grafanaToken = 'test-grafana-credential-only';
const target = {
  project,
  service: 'runner',
  scrapeToken: scrape,
  prometheus: { baseUrl: 'https://prometheus.example.invalid', token: promToken },
  grafana: {
    baseUrl: 'https://grafana.example.invalid',
    token: grafanaToken,
    folder: 'approved',
    dashboard: 'runlane-operations',
    datasource: 'runlane-prometheus',
    contact: 'project-runlane',
    contactToken,
    column,
  },
};
let app: FastifyInstance;
let cookies: Record<string, string>;
const provider = vi.fn<typeof fetch>();
const headers = (token: string) => ({ authorization: 'Bearer ' + token });
const promPath = `/api/observability/${project}/prometheus?metric=runners&range=1h`;
const grafanaPath = `/api/observability/${project}/grafana?range=6h`;

beforeEach(() => {
  provider.mockReset();
});
beforeAll(async () => {
  vi.stubEnv('WERKBANK_OBSERVABILITY_TARGETS', JSON.stringify([target]));
  app = await createTestApp({}, undefined, provider);
  for (const id of [project, foreignProject])
    app.ctx.repos.projects.create({ id, slug: id, name: id, sort: id });
  app.ctx.repos.columns.create({
    id: column,
    project_id: project,
    sort: 'a',
    name: 'Incidents',
    role: 'backlog',
  });
  cookies = await loginOwner(app);
}, 45000);
afterAll(async () => {
  await app?.close();
  vi.unstubAllEnvs();
});

test('scoped scrape tracks runner stop and return without exposing card or other project identifiers', async () => {
  const { repos } = app.ctx;
  const token = repos.apiTokens.create({
    name: 'scoped-runner',
    hash: 'fixture',
    project_id: project,
    scopes: ['runner'],
  });
  const runner = repos.runners.create({
    name: 'fixture-runner',
    kind: 'remote',
    token_id: token.id,
    capabilities: { executors: [], os: 'linux', tools: [], labels: [] },
    limits: { max_parallel: 1, resources: {} },
    status: 'online',
    last_seen_at: new Date().toISOString(),
  });
  const created = await app.inject({
    method: 'POST',
    url: `/api/projects/${project}/cards`,
    cookies,
    payload: { column_id: column, title: 'Private card' },
  });
  expect(created.statusCode).toBe(201);
  const card = created.json().card as { id: string };
  repos.runs.create({
    card_id: card.id,
    attempt: 1,
    status: 'failed',
    executor: 'fixture',
    prompt: 'Private prompt',
    started_at: new Date(Date.now() - 70_000).toISOString(),
    finished_at: new Date(Date.now() - 10_000).toISOString(),
  });
  const metric = (name: string, value: number) =>
    `runlane_${name}{runlane_project="${project}",service="runner"} ${value}`;
  const read = () => app.inject({ url: `/metrics?project=${project}`, headers: headers(scrape) });
  expect((await app.inject(`/metrics?project=${project}`)).statusCode).toBe(401);
  expect(
    (await app.inject({ url: `/metrics?project=${foreignProject}`, headers: headers(scrape) }))
      .statusCode,
  ).toBe(401);
  const samples = [];
  for (const last_seen_at of [
    new Date().toISOString(),
    new Date(Date.now() - 3_600_000).toISOString(),
    new Date().toISOString(),
  ]) {
    repos.runners.update(runner.id, { last_seen_at });
    const result = await read();
    expect(result.statusCode).toBe(200);
    expect(result.body).not.toContain(foreignProject);
    expect(result.body).not.toContain(runner.id);
    expect(result.body).not.toContain(card.id);
    expect(result.body).toContain(metric('failed_runs_last_hour', 1));
    const duration = /runlane_mean_run_duration_seconds_last_hour\{[^\n]*\} (.+)/.exec(
      result.body,
    )?.[1];
    expect(Number(duration)).toBeCloseTo(60, 1);
    expect(result.body).not.toContain('runlane_run_cost_coverage_ratio_last_hour');
    samples.push(result.body);
  }
  expect(samples[0]).toContain(metric('runners_online', 1));
  expect(samples[1]).toContain(metric('runners_with_missing_heartbeat', 1));
  expect(samples[2]).toContain(metric('runners_online', 1));
});

function providerSeries(url: URL, seriesProject = project) {
  const end = Number(url.searchParams.get('end'));
  const step = Number(url.searchParams.get('step'));
  return Response.json({
    status: 'success',
    data: {
      resultType: 'matrix',
      result: [
        {
          metric: { runlane_project: seriesProject, service: 'runner' },
          values: [
            [end - 3 * step, '1'],
            [end - 2 * step, '0'],
            [end, '1'],
          ],
        },
      ],
    },
  });
}

test('Prometheus ranges accept fixed project queries, preserve gaps, check session and reject foreign series', async () => {
  const list = await app.inject({ url: '/api/observability', cookies });
  expect(list.json().targets[0]).toMatchObject({ prometheus: ['read'], grafana: ['read'] });
  expect(list.body).not.toContain(promToken);
  expect((await app.inject(promPath)).statusCode).toBe(401);
  const foreignBearer = 'foreign-project-fixture';
  app.ctx.repos.apiTokens.create({
    name: 'foreign reader',
    project_id: foreignProject,
    hash: hashToken(foreignBearer),
    scopes: ['api:read'],
  });
  expect((await app.inject({ url: promPath, headers: headers(foreignBearer) })).statusCode).toBe(
    403,
  );
  expect(
    (await app.inject({ url: promPath.replace(project, foreignProject), cookies })).statusCode,
  ).toBe(404);
  expect((await app.inject({ url: promPath + '&query=up', cookies })).statusCode).toBe(400);
  expect(provider).not.toHaveBeenCalled();
  provider.mockImplementationOnce(async (input, init) => {
    const url = new URL(String(input));
    expect(url.pathname).toBe('/api/v1/query_range');
    expect(url.searchParams.get('query')).toContain(
      `runlane_runners_online{runlane_project="${project}",service="runner"}`,
    );
    expect(init).toMatchObject({
      headers: { authorization: 'Bearer ' + promToken },
      redirect: 'error',
    });
    return providerSeries(url);
  });
  const response = await app.inject({ url: promPath, cookies });
  expect(response.json()).toMatchObject({ state: 'available', latest: 1 });
  expect(
    response
      .json()
      .points.slice(-4)
      .map(({ value }: { value: number | null }) => value),
  ).toEqual([1, 0, null, 1]);
  provider.mockResolvedValueOnce(
    Response.json({ status: 'success', data: { resultType: 'matrix', result: [] } }),
  );
  expect((await app.inject({ url: promPath, cookies })).json()).toMatchObject({
    state: 'missing',
    latest: null,
  });
  provider.mockImplementationOnce(async (input) =>
    providerSeries(new URL(String(input)), foreignProject),
  );
  expect((await app.inject({ url: promPath, cookies })).statusCode).toBe(404);
  provider.mockResolvedValueOnce(new Response(null, { status: 401 }));
  expect((await app.inject({ url: promPath, cookies })).json().error.code).toBe(
    'observability.reconnect',
  );
  provider.mockResolvedValueOnce(
    new Response(null, { status: 429, headers: { 'Retry-After': '20' } }),
  );
  const limited = await app.inject({ url: promPath, cookies });
  expect(limited.statusCode).toBe(429);
  expect(limited.headers['retry-after']).toBe('20');
  provider.mockImplementationOnce(async (input) => {
    app.ctx.repos.projects.update(project, { archived: true });
    return providerSeries(new URL(String(input)));
  });
  expect((await app.inject({ url: promPath, cookies })).statusCode).toBe(404);
  app.ctx.repos.projects.update(project, { archived: false });
});

test('Grafana link verifies the dashboard UID, folder and datasource', async () => {
  const fixture = (folderUid: string, uid = 'runlane-prometheus') =>
    Response.json({
      dashboard: {
        uid: target.grafana.dashboard,
        panels: [{ datasource: { type: 'prometheus', uid } }],
      },
      meta: { folderUid, url: '/d/runlane-operations/operations' },
    });
  provider
    .mockResolvedValueOnce(fixture('foreign-folder'))
    .mockResolvedValueOnce(fixture('approved', 'other-datasource'))
    .mockResolvedValueOnce(fixture('approved'));
  for (let i = 0; i < 2; i++)
    expect((await app.inject({ url: grafanaPath, cookies })).statusCode).toBe(404);
  const linked = await app.inject({ url: grafanaPath, cookies });
  expect(linked.json().href).toBe(
    'https://grafana.example.invalid/d/runlane-operations/operations?from=now-6h&to=now&var-service=runner',
  );
});

test('Grafana contact reconciles repeated warning and recovery into one project card', async () => {
  const url = `/api/observability/${project}/grafana/alerts`;
  const payload = (status: 'firing' | 'resolved', receiver = target.grafana.contact) => ({
    receiver,
    alerts: [
      {
        status,
        fingerprint: 'ab0123456789abcd',
        startsAt: '2026-01-01T10:00:00Z',
        endsAt: status === 'resolved' ? '2026-01-01T10:12:00Z' : '0001-01-01T00:00:00Z',
        annotations: { summary: 'untrusted message' },
        labels: {
          alertname: 'RunlaneRunnerHeartbeatMissing',
          runlane_project: project,
          service: 'runner',
        },
      },
    ],
  });
  const send = (status: 'firing' | 'resolved', receiver?: string) =>
    app.inject({
      method: 'POST',
      url,
      headers: headers(contactToken),
      payload: payload(status, receiver),
    });
  expect((await app.inject({ method: 'POST', url, payload: payload('firing') })).statusCode).toBe(
    401,
  );
  expect((await send('firing', 'foreign-receiver')).statusCode).toBe(404);
  expect((await send('firing')).json()).toEqual({ changed: 1 });
  expect((await send('firing')).json()).toEqual({ changed: 0 });
  expect((await send('resolved')).json()).toEqual({ changed: 1 });
  expect((await send('resolved')).json()).toEqual({ changed: 0 });
  expect((await send('firing')).json()).toEqual({ changed: 0 });
  const cards = app.ctx.repos.cards
    .list()
    .filter((card) => card.external_ref?.provider === 'grafana');
  expect(cards).toHaveLength(1);
  expect(cards[0]!.external_ref?.resolved_at).toBe('2026-01-01T10:12:00.000Z');
  expect(cards[0]!.body).not.toContain('untrusted message');
  expect(app.ctx.repos.cardComments.listByCard(cards[0]!.id)).toHaveLength(1);
});
