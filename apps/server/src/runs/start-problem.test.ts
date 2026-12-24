/** A start that cannot work says why: missing folder, daily limit. */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createRunHarness, type RunHarness } from '../testing/runs.ts';

let h: RunHarness;
afterEach(() => h.close());

const repos = '/api/projects/demo/repos';
const repo = (name: string, local_path: string) => ({ provider: 'local', name, local_path });

describe('the folder of a local repository', () => {
  beforeEach(async () => {
    h = await createRunHarness({ RUNLANE_EMBEDDED_RUNNER: '1' });
  });

  const post = (url: string, payload: object) =>
    h.app.inject({ method: 'POST', url, cookies: h.cookies, payload });

  test('a checking request warns and saves nothing', async () => {
    const missing = await post(repos + '?check=true', repo('weg', join(h.box.root, 'weg')));
    expect(missing.statusCode).toBe(200);
    expect(missing.json()).toEqual({ warning: 'path_missing' });
    mkdirSync(join(h.box.root, 'leer'));
    const plain = await post(repos + '?check=true', repo('leer', join(h.box.root, 'leer')));
    expect(plain.json()).toEqual({ warning: 'not_a_repo' });
    expect((await h.api('GET', repos)).repos).toHaveLength(1);
  });

  test('a warning never blocks saving', async () => {
    const saved = await post(repos, repo('weg', join(h.box.root, 'weg')));
    expect(saved.statusCode).toBe(201);
    expect(saved.json()).toMatchObject({ warning: 'path_missing', repo: { name: 'weg' } });
    const changed = await h.api('PATCH', repos + '/' + saved.json().repo.id, {
      local_path: h.box.seed,
    });
    expect(changed).not.toHaveProperty('warning');
  });

  test('a usable folder is saved without a warning', async () => {
    const saved = await post(repos + '?check=true', repo('gut', h.box.seed));
    expect(saved.statusCode).toBe(201);
    expect(saved.json()).not.toHaveProperty('warning');
  });

  test('only the owner gets the check', async () => {
    const anonymous = await h.app.inject({
      method: 'POST',
      url: repos + '?check=true',
      payload: repo('weg', '/nirgendwo'),
    });
    expect(anonymous.statusCode).toBeGreaterThanOrEqual(401);
    const token = await h.api('POST', '/api/api-tokens', {
      name: 'skript',
      scopes: ['api:read', 'api:write'],
      project_id: h.app.ctx.repos.projects.findBySlug('demo')!.id,
    });
    const scripted = await h.app.inject({
      method: 'POST',
      url: repos + '?check=true',
      headers: { authorization: `Bearer ${token.secret}` },
      payload: repo('weg', '/nirgendwo'),
    });
    expect(scripted.statusCode).toBe(403);
    expect(scripted.body).not.toContain('path_missing');
  });
});

describe('a runner elsewhere', () => {
  beforeEach(async () => {
    h = await createRunHarness();
  });

  test('has its own folders, so there is no warning', async () => {
    const response = await h.app.inject({
      method: 'POST',
      url: repos + '?check=true',
      cookies: h.cookies,
      payload: repo('weg', '/nirgendwo'),
    });
    expect(response.statusCode).toBe(201);
    expect(response.json()).not.toHaveProperty('warning');
  });

  test('a missing folder is tried once and not repeated', async () => {
    const host = h.host(['claude-code']);
    const card = await h.card({ agent_config: { executor: 'claude-code' } });
    const { run } = await h.claim(host, card.id);
    await h.finish(host, run, {
      status: 'failed',
      exit_reason: 'repo_path_missing',
      phase: 'prepare',
      result: null,
    });
    expect(h.runsOf(card.id)).toHaveLength(1);
    expect(h.comments(card.id).join(' ')).toContain('Repository-Ordner');
    const detail = await h.api('GET', `/api/cards/${card.id}`);
    expect(detail.external_pending).toHaveLength(0);
    const data = await h.api('GET', `/api/cards/${card.id}/runs`);
    expect(data.last_failure).toMatchObject({ attempt: 1, exit_reason: 'repo_path_missing' });
  });

  test('a repeated start says what failed', async () => {
    h.service.random = () => 0.5;
    const host = h.host();
    const card = await h.card();
    const { run } = await h.claim(host, card.id);
    await h.service.event(host.id, {
      type: 'event',
      run_id: run.id,
      seq: 0,
      epoch: run.epoch,
      event: { type: 'log', payload: { level: 'error', message: 'git fetch fehlgeschlagen' } },
    });
    await h.finish(host, run, {
      status: 'failed',
      exit_reason: 'prepare_failed',
      phase: 'prepare',
      result: null,
    });
    const data = await h.api('GET', `/api/cards/${card.id}/runs`);
    expect(data.runs.at(-1)).toMatchObject({ status: 'queued' });
    expect(data.last_failure).toMatchObject({
      exit_reason: 'prepare_failed',
      message: 'git fetch fehlgeschlagen',
    });
  });

  test('the runs of today are counted as the limit counts them', async () => {
    const card = await h.card();
    const path = `/api/cards/${card.id}/runs`;
    expect((await h.api('GET', path)).runs_today).toEqual({ used: 0, limit: 3 });
    for (let i = 0; i < 3; i++) {
      const run = h.service.enqueue(card.id, { actor: 'system' });
      h.service.cancel(run.id, 'system');
    }
    expect((await h.api('GET', path)).runs_today).toEqual({ used: 3, limit: 3 });
  });
});
