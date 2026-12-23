import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { lockServer } from '@runlane/db/server-lock';
import { connectionPair, RunnerAgent, createFakeExecutor } from '@runlane/runner-core';
import { runnerHub } from './runners/hub.ts';
import { createTestApp, loginOwner } from './testing/app.ts';
import { loadConfig } from './config.ts';
import { runService } from './runs/service.ts';
import { resolveExternal, unresolved } from './runs/external.ts';

test('a scheduler lock survives a second startup attempt and is reusable on shutdown', () => {
  const path = mkdtempSync(join(tmpdir(), 'runlane-lock-'));
  try {
    const unlock = lockServer(path);
    expect(() => lockServer(path)).toThrow('verwendet');
    unlock();
    lockServer(path)();
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
});

test('team profile requires TLS and a separate runner', () => {
  expect(() => loadConfig({ RUNLANE_TEAM: '1' })).toThrow('HTTPS');
  expect(() =>
    loadConfig({
      RUNLANE_TEAM: '1',
      RUNLANE_PUBLIC_URL: 'https://test.example',
      RUNLANE_EMBEDDED_RUNNER: '1',
    }),
  ).toThrow();
});

test('two projects, individual accounts and two scoped runners cannot cross project boundaries', async () => {
  const root = mkdtempSync(join(tmpdir(), 'runlane-team-'));
  const app = await createTestApp(
    { RUNLANE_DATA: root, RUNLANE_TEAM: '1', RUNLANE_PUBLIC_URL: 'https://local.example' },
    undefined,
    async () => {
      throw new Error('offline');
    },
  );
  const agents: RunnerAgent[] = [];
  try {
    const owner = await loginOwner(app);
    const post = async (path: string, payload: object, status = 201) => {
      const response = await app.inject({
        url: '/api/' + path,
        method: 'POST',
        payload,
        cookies: owner,
      });
      expect(response.statusCode, response.body).toBe(status);
      return response.json();
    };
    await post('api-tokens', { name: 'global', scopes: ['runner'], allow_global: true }, 400);
    const team = await Promise.all(
      ['a', 'b'].map(async (name) => {
        const { project, columns } = await post('projects', {
          slug: 'example-' + name,
          name: 'Example ' + name,
        });
        expect(project.defaults.independent_approval).toBe(true);
        const email = 'synthetic-account-' + name + '@example.invalid';
        const password = 'local-example-' + name + '-password';
        const { id } = await post('team', { name, email, password });
        // Stands for the first login, where the account replaces the password set by the owner.
        app.ctx.repos.users.update(id, { must_change_password: false });
        const memberPath = '/api/team/' + id + '/projects/' + project.id;
        const grant = async (role: string | null) =>
          expect(
            (
              await app.inject({
                url: memberPath,
                method: 'PUT',
                payload: { role },
                cookies: owner,
              })
            ).statusCode,
          ).toBe(204);
        await grant('reviewer');
        const session = await app.inject({
          method: 'POST',
          url: '/api/auth/login',
          payload: { email, password },
        });
        expect(session.statusCode).toBe(200);
        const cookies = Object.fromEntries(session.cookies.map((c) => [c.name, c.value]));
        const { card } = await post('projects/' + project.slug + '/cards', {
          title: 'Example ' + name,
          column_id: columns[0].id,
          kind: 'research',
          body: 'Offline only',
          agent_config: { executor: 'fake' },
        });
        const { token } = await post('api-tokens', {
          name: 'synthetic-runner-' + name,
          scopes: ['runner'],
          project_id: project.id,
          expires_at: new Date(Date.now() + 60_000).toISOString(),
        });
        const credential = app.ctx.repos.apiTokens.get(token.id)!;
        const agent = new RunnerAgent({
          connect: async () => {
            const [server, client] = connectionPair();
            runnerHub(app.ctx).accept(server, { kind: 'remote', token: credential });
            return Object.assign(client, { serverUrl: 'https://local.example' });
          },
          dataDir: join(root, 'worker-' + name),
          limits: { max_parallel: 1, resources: {} },
          executors: [createFakeExecutor({ steps: [] })],
        });
        agents.push(agent);
        await agent.start();
        await expect.poll(() => agent.runnerId).toBeTruthy();
        return { agent, card, project, cookies, grant };
      }),
    );
    const service = runService(app.ctx);
    for (const own of team) {
      const other = team.find((row) => row !== own)!;
      const get = (url: string) => app.inject({ url: '/api/' + url, cookies: own.cookies });
      expect((await get('projects/' + other.project.slug + '/board?view=compact')).statusCode).toBe(
        403,
      );
      const list = await get('workspace?view=compact');
      expect(list.json().rows.map((row: string[]) => row[0])).toEqual([own.card.id]);
      expect((await get('runs?view=board&project_id=' + other.project.id)).json().runs).toEqual([]);
      const run = service.enqueue(own.card.id, { actor: 'system' });
      await expect.poll(() => service.get(run.id).status, { timeout: 10_000 }).toBe('succeeded');
      expect(service.get(run.id).runner_id).toBe(own.agent.runnerId);
      await own.grant(null);
      expect((await get('workspace')).statusCode).toBe(401);
    }
    const first = team[0]!;
    // A receipt for an unobserved, non-synthetic command is lost.
    const lost = app.ctx.repos.runs.create({
      card_id: first.card.id,
      runner_id: first.agent.runnerId!,
      status: 'running',
      attempt: 2,
      executor: 'codex-cli',
      prompt: 'offline',
    });
    await service.runnerLost(first.agent.runnerId!);
    await service.runnerLost(first.agent.runnerId!);
    const pending = unresolved(app.ctx.repos.cardEvents.listByCard(first.card.id));
    expect(pending).toHaveLength(1);
    expect(pending[0]!.payload.tool).toBe('runner.shell-or-git');
    expect(() => service.retry(lost.id, 'system')).toThrow();
    resolveExternal(
      app.ctx,
      first.card.id,
      pending[0]!.id,
      true,
      'Fixture verified the side effect',
      'system',
    );
    expect(unresolved(app.ctx.repos.cardEvents.listByCard(first.card.id))).toHaveLength(0);
  } finally {
    await Promise.all(agents.map((a) => a.stop()));
    await app.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 45000);
