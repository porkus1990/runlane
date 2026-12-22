import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, test, vi } from 'vitest';
import { connectWebSocket, RunnerAgent } from '@werkbank/runner-core';
import { hashToken, randomToken } from '../auth/tokens.ts';
import { runnerHub } from '../runners/hub.ts';
import { createTestApp, loginOwner } from '../testing/app.ts';

test('local example crosses a real socket once, uses no executor and respects project + revocation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'example-test-'));
  const app = await createTestApp({ WERKBANK_DATA: join(dir, 'server') });
  const agentDir = join(dir, 'worker');
  const secret = randomToken('wb_');
  const url = await app.listen({ port: 0, host: '127.0.0.1' });
  const agent = new RunnerAgent({
    connect: () => connectWebSocket(url, secret),
    executors: [],
    dataDir: agentDir,
    limits: { max_parallel: 1, resources: {} },
  });
  try {
    const cookies = await loginOwner(app);
    const { projects, apiTokens } = app.ctx.repos;
    const project = projects.create({ name: 'A', slug: 'example-a', sort: 'a' });
    const other = projects.create({ name: 'B', slug: 'example-b', sort: 'b' });
    const token = apiTokens.create({
      name: 'Worker',
      hash: hashToken(secret),
      scopes: ['runner'],
      project_id: project.id,
      expires_at: null,
    });
    await agent.start();
    await expect.poll(() => agent.runnerId).toBeTruthy();
    const example = vi.spyOn(runnerHub(app.ctx), 'example');
    const payload = { runner_id: agent.runnerId, project_id: project.id, request_id: randomUUID() };
    const post = (project_id = project.id) =>
      app.inject({
        method: 'POST',
        url: '/api/diagnostics/example',
        cookies,
        payload: { ...payload, project_id },
      });
    expect((await post(other.id)).statusCode).toBe(403);
    const [a, b] = await Promise.all([post(), post()]);
    expect(a.json()).toMatchObject({ ok: true, reason: 'ok' });
    expect(a.body).toBe(b.body);
    expect(example).toHaveBeenCalledTimes(1);
    expect((await readdir(agentDir)).filter((d) => d.startsWith('example-'))).toEqual([]);
    apiTokens.delete(token.id);
    expect((await post()).statusCode).toBe(403);
  } finally {
    await agent.stop();
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 20000);
