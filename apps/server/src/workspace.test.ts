import { expect, test } from 'vitest';
import { isFinalStatus, type Column, type Project, type RunStatus } from '@werkbank/shared';
import { attention, packWork, type WorkCard } from '@werkbank/shared/workspace';
import { SESSION_COOKIE } from './auth/session.ts';
import { hashToken } from './auth/tokens.ts';
import { createTestApp, loginOwner } from './testing/app.ts';

test('overview preserves active work and ordered attention without exposing other projects', async () => {
  const app = await createTestApp();
  try {
    const owner = await loginOwner(app);
    async function project(slug: string) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/projects',
        cookies: owner,
        payload: { name: slug, slug },
      });
      expect(response.statusCode).toBe(201);
      return response.json<{ project: Project; columns: Column[] }>();
    }
    const visible = await project('visible');
    const foreign = await project('foreign');
    const { repos } = app.ctx;
    function card(role: Column['role'], title: string) {
      return repos.cards.create({
        project_id: visible.project.id,
        column_id: visible.columns.find((column) => column.role === role)!.id,
        title,
      });
    }
    const quiet = card('backlog', 'Quiet draft');
    const running = card('backlog', 'Active run');
    const queued = card('backlog', 'Queued run');
    const question = card('backlog', 'Question');
    const review = card('review', 'Review');
    const failed = card('backlog', 'Failed');
    const done = card('done', 'Accepted');
    const refused = card('backlog', 'Refused start');
    const notReady = card('running', 'Existing card in automatic column');
    const other = repos.cards.create({
      project_id: foreign.project.id,
      column_id: foreign.columns.find((column) => column.role === 'review')!.id,
      title: 'Private review',
    });
    function run(id: string, attempt: number, status: RunStatus, summary?: string) {
      repos.runs.create({
        card_id: id,
        attempt,
        status,
        executor: 'fixture',
        prompt: 'Synthetic prompt',
        ...(summary ? { result: { summary } } : {}),
      });
    }
    run(running.id, 1, 'failed');
    run(running.id, 2, 'running');
    run(queued.id, 1, 'queued');
    run(question.id, 1, 'needs_input');
    run(review.id, 1, 'succeeded', 'Old summary');
    run(review.id, 2, 'succeeded', 'Current summary');
    run(failed.id, 1, 'failed');
    repos.cardComments.create({
      card_id: question.id,
      kind: 'question',
      author: 'system',
      body: 'Which file?',
    });
    repos.cardEvents.create({ card_id: done.id, type: 'accepted', actor: 'system' });
    repos.cardEvents.create({ card_id: refused.id, type: 'start_blocked', actor: 'system' });
    const user = repos.users.create({
      name: 'Viewer',
      email: 'viewer@example.invalid',
      password_hash: 'unused',
      role: 'member',
    });
    repos.access.members.create({
      user_id: user.id,
      project_id: visible.project.id,
      role: 'viewer',
    });
    const sessionToken = 'local-workspace-test-session';
    repos.sessions.create({
      user_id: user.id,
      token_hash: hashToken(sessionToken),
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    });
    const cookies = { [SESSION_COOKIE]: sessionToken };
    const get = (query = '') => app.inject({ url: '/api/workspace' + query, cookies });
    const { cards } = (await get()).json<{ cards: WorkCard[] }>();
    const result = await get('?view=overview');
    const expected = cards.filter(
      (entry) => attention(entry) || (entry.status && !isFinalStatus(entry.status)),
    );
    expect(result.statusCode).toBe(200);
    expect(result.headers['cache-control']).toBe('no-store');
    expect(result.json()).toEqual({ rows: expected.map(packWork) });
    expect(expected.map((entry) => entry.id)).toEqual(
      expect.arrayContaining([
        running.id,
        queued.id,
        question.id,
        review.id,
        failed.id,
        refused.id,
        notReady.id,
      ]),
    );
    expect(expected.map((entry) => entry.id)).not.toContain(quiet.id);
    expect(cards.map((entry) => entry.id)).not.toContain(other.id);
    expect(cards.find((entry) => entry.id === running.id)?.status).toBe('running');
    expect(cards.find((entry) => entry.id === question.id)?.hint).toBe('Which file?');
    expect(cards.find((entry) => entry.id === review.id)?.hint).toBe('Current summary');
    expect(cards.find((entry) => entry.id === done.id)?.accepted).toBe(true);
    expect((await get('?view=counts')).json()).toEqual({
      count: cards.filter(attention).length,
      queued: true,
    });
    expect((await get('?view=compact&limit=2')).json()).toEqual({
      rows: cards.slice(0, 2).map(packWork),
      next: 2,
    });
    repos.projects.update(visible.project.id, { archived: true });
    expect((await get('?view=overview')).json()).toEqual({ rows: [] });
    const revoke = await app.inject({
      method: 'PUT',
      url: `/api/team/${user.id}/projects/${visible.project.id}`,
      cookies: owner,
      payload: { role: null },
    });
    expect(revoke.statusCode).toBe(204);
    expect((await get('?view=overview')).statusCode).toBe(401);
  } finally {
    await app.close();
  }
}, 20_000);
