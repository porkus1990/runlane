/**
 * Test harness for the run service: an app with one project and a local repository, plus a
 * "protocol runner" (`host`) whose reports the test sends itself.
 */
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { expect } from 'vitest';
import { createSandbox, type Sandbox } from '@runlane/runner-core/testing/git';
import type { Card, Column, ProjectDefaults, Run, RunResult, Runner } from '@runlane/shared';
import { hashToken, randomToken } from '../auth/tokens.ts';
import type { RunFinishedMessage } from '../runners/dispatcher.ts';
import { runService } from '../runs/service.ts';
import { createTestApp, loginOwner } from './app.ts';

export async function createRunHarness(env: Record<string, string> = {}) {
  const box: Sandbox = createSandbox();
  const app: FastifyInstance = await createTestApp({
    RUNLANE_DATA: join(box.root, 'server'),
    ...env,
  });
  await app.ready();
  const cookies = await loginOwner(app);

  async function api(method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object, status = 0) {
    const response = await app.inject({ method, url, cookies, ...(payload ? { payload } : {}) });
    if (status) expect(response.statusCode, response.body).toBe(status);
    else expect(response.statusCode, response.body).toBeLessThan(300);
    return response.body ? response.json() : null;
  }

  const created = await api('POST', '/api/projects', { slug: 'demo', name: 'Demo' });
  const columns: Column[] = created.columns;
  await api('POST', '/api/projects/demo/repos', {
    provider: 'local',
    name: 'demo',
    local_path: box.remote,
  });
  const projectId = () => app.ctx.repos.projects.findBySlug('demo')!.id;

  let hosts = 0;

  return {
    app,
    box,
    api,
    cookies,
    columns,
    service: runService(app.ctx),
    async close() {
      await app.close();
      box.remove();
    },
    column: (name: string) => columns.find((c) => c.name === name)!.id,
    columnOf: (cardId: string) =>
      columns.find((c) => c.id === app.ctx.repos.cards.get(cardId)!.column_id)!.name,
    runsOf: (cardId: string): Run[] => app.ctx.repos.runs.listByCard(cardId),
    comments: (cardId: string) =>
      app.ctx.repos.cardComments.listByCard(cardId).map((c) => c.body),
    events: (cardId: string) => app.ctx.repos.cardEvents.listByCard(cardId),
    /** Replaces the project defaults without the side effects of the API. */
    defaults(defaults: ProjectDefaults): void {
      app.ctx.repos.projects.update(projectId(), { defaults });
    },
    async card(patch: object = {}): Promise<Card> {
      const { card } = await api('POST', '/api/projects/demo/cards', {
        column_id: columns.find((c) => c.name === 'Bereit')!.id,
        title: 'Aufgabe',
        body: 'Tu was.',
        agent_config: { executor: 'fake' },
        ...patch,
      });
      return card;
    },
    host(executors = ['fake'], name = `weg-${++hosts}`): Runner {
      const { apiTokens, runners } = app.ctx.repos;
      const token = apiTokens.create({
        name,
        project_id: projectId(),
        hash: hashToken(randomToken()),
        scopes: ['runner'],
        expires_at: null,
      });
      return runners.create({
        name,
        kind: 'remote',
        token_id: token.id,
        status: 'online',
        capabilities: { executors, os: 'linux', tools: [], labels: [] },
        limits: { max_parallel: 4, resources: {} },
      });
    },
    /** Queues the card and hands it to the host. */
    async claim(host: Runner, cardId: string) {
      runService(app.ctx).enqueue(cardId, { actor: 'system' });
      return (await runService(app.ctx).claim(host))!;
    },
    async running(host: Runner, run: Run) {
      await runService(app.ctx).event(host.id, {
        type: 'event',
        run_id: run.id,
        seq: 0,
        epoch: run.epoch,
        event: { type: 'status', payload: { status: 'running' } },
      });
    },
    finish(
      host: Runner,
      run: Run,
      patch: Partial<RunFinishedMessage> & { result?: RunResult | null } = {},
    ) {
      return runService(app.ctx).finished(host.id, {
        type: 'finished',
        run_id: run.id,
        epoch: run.epoch,
        status: 'succeeded',
        exit_reason: null,
        result: { summary: 'Fertig.' },
        usage: null,
        session_ref: 'sitzung',
        ...patch,
      });
    },
  };
}
export type RunHarness = Awaited<ReturnType<typeof createRunHarness>>;
