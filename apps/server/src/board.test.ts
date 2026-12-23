import { runRepo } from './new-project/state.ts';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { ServerEvent } from '@runlane/shared';
import { moveCard } from './board/cards.ts';
import { onCardEntered, type CardEntered } from './board/hooks.ts';
import { createTestApp, loginOwner } from './testing/app.ts';

let app: FastifyInstance;
let cookies: Record<string, string>;
let events: ServerEvent[];

beforeEach(async () => {
  app = await createTestApp();
  cookies = await loginOwner(app);
  events = [];
  app.ctx.events.subscribe({ send: (event) => events.push(event), close: () => {} });
});
afterEach(() => app.close());

async function call(method: InjectOptions['method'], url: string, payload?: object) {
  const response = await app.inject({
    method: method!,
    url,
    cookies,
    ...(payload ? { payload } : {}),
  });
  return { status: response.statusCode, body: response.body ? response.json() : null };
}

async function createProject(slug = 'demo') {
  const { status, body } = await call('POST', '/api/projects', { slug, name: slug });
  expect(status).toBe(201);
  return body;
}

async function createCard(project: string, column_id: string, title: string, extra = {}) {
  const { status, body } = await call('POST', `/api/projects/${project}/cards`, {
    column_id,
    title,
    ...extra,
  });
  expect(status).toBe(201);
  return body.card;
}

const titles = async (columnId: string) =>
  (await call('GET', `/api/cards?column_id=${columnId}`)).body.cards.map(
    (c: { title: string }) => c.title,
  );

describe('projects', () => {
  test('needs a login', async () => {
    expect((await app.inject('/api/projects')).statusCode).toBe(401);
  });

  test('are created with the standard columns', async () => {
    const { project, columns } = await createProject();
    expect(columns.map((c: { name: string }) => c.name)).toEqual([
      'Ideen',
      'Bereit',
      'Umsetzung',
      'Wartet auf dich',
      'Review',
      'Erledigt',
    ]);
    expect(columns[2].trigger).toEqual({ on_enter: 'start_run', require_ready: true });
    expect((await call('GET', '/api/projects/demo')).body.project.id).toBe(project.id);
    expect(events.map((e) => e.type)).toContain('project.created');
  });

  test('reject a used slug, sort, archive and delete', async () => {
    const first = (await createProject('a')).project;
    const second = (await createProject('b')).project;
    expect((await call('POST', '/api/projects', { slug: 'a', name: 'x' })).body.error.code).toBe(
      'board.slug_taken',
    );
    expect((await call('PATCH', '/api/projects/b', { slug: 'a' })).status).toBe(409);

    await call('POST', '/api/projects/b/move', { before_id: first.id });
    const list = (await call('GET', '/api/projects')).body.projects;
    expect(list.map((p: { id: string }) => p.id)).toEqual([second.id, first.id]);

    await createCard('a', (await call('GET', '/api/projects/a')).body.columns[0].id, 'x');
    expect((await call('GET', '/api/projects')).body.projects[1].card_counts).toEqual({
      backlog: 1,
    });
    expect((await call('DELETE', '/api/projects/a')).body.error.code).toBe(
      'board.confirm_mismatch',
    );
    await call('PATCH', '/api/projects/a', { archived: true });
    expect((await call('GET', '/api/projects')).body.projects).toHaveLength(1);
    expect((await call('GET', '/api/cards')).body.cards).toHaveLength(0);
    expect((await call('DELETE', '/api/projects/a', { confirm: 'a' })).status).toBe(204);
    expect((await call('GET', '/api/projects/a')).status).toBe(404);
  });

  test('keep exactly one primary repository', async () => {
    await createProject();
    const add = (name: string, extra = {}) =>
      call('POST', '/api/projects/demo/repos', { provider: 'github', owner: 'o', name, ...extra });
    const one = (await add('one')).body.repo;
    expect(one).toMatchObject({ primary: true, default_branch: 'main' });
    const two = (await add('two', { primary: true })).body.repo;
    let repos = (await call('GET', '/api/projects/demo/repos')).body.repos;
    expect(repos.map((r: { primary: boolean }) => r.primary)).toEqual([false, true]);

    expect((await add('two')).body.error.code).toBe('board.repo_exists');
    await call('DELETE', `/api/projects/demo/repos/${two.id}`);
    repos = (await call('GET', '/api/projects/demo/repos')).body.repos;
    expect(repos).toMatchObject([{ id: one.id, primary: true }]);
  });

  test('reject repository names that could escape paths or inject options', async () => {
    await createProject();
    for (const bad of [{ name: '..' }, { owner: 'a/../b' }, { default_branch: '--upload' }]) {
      const response = await call('POST', '/api/projects/demo/repos', {
        provider: 'github',
        owner: 'o',
        name: 'n',
        ...bad,
      });
      expect(response.status).toBe(400);
    }
  });
});

describe('columns', () => {
  test('are added, renamed, moved and deleted', async () => {
    const { columns } = await createProject();
    const added = (
      await call('POST', '/api/projects/demo/columns', { name: 'Test', after_id: columns[0].id })
    ).body.column;
    await call('PATCH', `/api/columns/${added.id}`, { name: 'Prüfen', wip_limit: 2 });
    await call('POST', `/api/columns/${added.id}/move`, { before_id: columns[0].id });
    const list = (await call('GET', '/api/projects/demo/columns')).body.columns;
    expect(list[0]).toMatchObject({ name: 'Prüfen', wip_limit: 2, role: 'custom' });
    expect((await call('DELETE', `/api/columns/${added.id}`)).status).toBe(204);
  });

  test('with cards are only deleted with a target column', async () => {
    const { columns } = await createProject();
    const card = await createCard('demo', columns[0].id, 'a');
    const old = await createCard('demo', columns[0].id, 'b');
    await call('PATCH', `/api/cards/${old.id}`, { archived: true });

    const refused = await call('DELETE', `/api/columns/${columns[0].id}`);
    expect(refused.body.error).toMatchObject({
      code: 'board.column_not_empty',
      details: { cards: 2, archived: 1 },
    });
    const url = `/api/columns/${columns[0].id}?move_to=${columns[1].id}`;
    expect((await call('DELETE', url)).status).toBe(204);
    for (const id of [card.id, old.id]) {
      expect((await call('GET', `/api/cards/${id}`)).body.card.column_id).toBe(columns[1].id);
    }
  });
});

describe('cards', () => {
  test('are numbered per project and found by reference', async () => {
    const { columns } = await createProject();
    const other = await createProject('other');
    expect((await createCard('demo', columns[0].id, 'a')).ref).toBe('DEMO-1');
    expect((await createCard('demo', columns[0].id, 'b')).ref).toBe('DEMO-2');
    expect((await createCard('other', other.columns[0].id, 'c')).ref).toBe('OTHER-1');
    expect((await call('GET', '/api/cards/demo-2')).body.card.title).toBe('b');
    expect((await call('GET', '/api/cards/DEMO-9')).status).toBe(404);
    const foreign = await call('POST', '/api/projects/demo/cards', {
      column_id: other.columns[0].id,
      title: 'x',
    });
    expect(foreign.body.error.code).toBe('board.unknown_column');
  });

  test('keep their order when moved and record the history', async () => {
    const { columns } = await createProject();
    const [from, to] = columns;
    const a = await createCard('demo', from.id, 'a');
    const b = await createCard('demo', from.id, 'b');
    const c = await createCard('demo', from.id, 'c');
    const move = (id: string, body: object) => call('POST', `/api/cards/${id}/move`, body);

    await move(c.id, { column_id: from.id, before_id: a.id });
    expect(await titles(from.id)).toEqual(['c', 'a', 'b']);
    await move(c.id, { column_id: from.id, after_id: a.id, before_id: b.id });
    expect(await titles(from.id)).toEqual(['a', 'c', 'b']);
    await move(a.id, { column_id: from.id });
    expect(await titles(from.id)).toEqual(['c', 'b', 'a']);
    await move(b.id, { column_id: to.id });
    await move(a.id, { column_id: to.id, before_id: b.id });
    expect(await titles(to.id)).toEqual(['a', 'b']);

    const stale = await move(c.id, { column_id: to.id, after_id: c.id });
    expect(stale.body.error.code).toBe('board.invalid_neighbor');

    const history = (await call('GET', `/api/cards/${b.id}/events`)).body.events;
    expect(history.map((e: { type: string }) => e.type)).toEqual(['created', 'moved']);
    expect(history[1].payload).toMatchObject({ from_column_id: from.id, to_column_id: to.id });
    expect(history[1].actor).toMatch(/^user:/);
  });

  test('announce entering a column to server hooks', async () => {
    const { columns } = await createProject();
    const entered: CardEntered[] = [];
    onCardEntered(app, (e) => void entered.push(e));
    onCardEntered(app, () => {
      throw new Error('a broken hook must not break the request');
    });

    const card = await createCard('demo', columns[0].id, 'a');
    moveCard(app.ctx, card.id, { column_id: columns[0].id }, 'system');
    moveCard(app.ctx, card.id, { column_id: columns[2].id }, 'system');
    await new Promise((resolve) => setImmediate(resolve));

    expect(entered.map((e) => [e.from_column_id, e.to_column_id])).toEqual([
      [null, columns[0].id],
      [columns[0].id, columns[2].id],
    ]);
    expect(events.filter((e) => e.type === 'card.moved')).toHaveLength(2);
  });

  test('are changed, archived and restored', async () => {
    const { columns } = await createProject();
    const card = await createCard('demo', columns[0].id, 'a');
    await createCard('demo', columns[0].id, 'b');

    await call('PATCH', `/api/cards/${card.id}`, { title: 'a2', priority: 'hoch' });
    await call('PATCH', `/api/cards/${card.id}`, { title: 'a2' });
    await call('PATCH', `/api/cards/${card.id}`, { archived: true });
    expect(await titles(columns[0].id)).toEqual(['b']);
    const move = await call('POST', `/api/cards/${card.id}/move`, { column_id: columns[1].id });
    expect(move.body.error.code).toBe('board.card_archived');
    await call('PATCH', `/api/cards/${card.id}`, { archived: false });
    expect(await titles(columns[0].id)).toEqual(['b', 'a2']);

    const history = (await call('GET', `/api/cards/${card.id}`)).body.events;
    expect(history.map((e: { type: string }) => e.type)).toEqual([
      'created',
      'updated',
      'archived',
      'restored',
    ]);
    expect(history[1].payload.fields).toEqual(['title', 'priority']);
  });

  test('wait for other cards without cycles', async () => {
    const { columns } = await createProject();
    const a = await createCard('demo', columns[0].id, 'a');
    const b = await createCard('demo', columns[5].id, 'b', { depends_on: [a.id] });
    const c = await createCard('demo', columns[0].id, 'c', { depends_on: [b.id, b.id] });
    expect(c.depends_on).toEqual([b.id]);

    const set = (id: string, depends_on: string[]) =>
      call('PATCH', `/api/cards/${id}`, { depends_on });
    expect((await set(a.id, [c.id])).body.error.code).toBe('board.dependency_cycle');
    expect((await set(a.id, [a.id])).body.error.code).toBe('board.invalid_dependency');

    const detail = (await call('GET', `/api/cards/${b.id}`)).body;
    expect(detail.dependencies).toMatchObject([{ ref: 'DEMO-1', done: false }]);
    expect(detail.dependents).toMatchObject([{ ref: 'DEMO-3' }]);
    expect((await call('GET', `/api/cards/${c.id}`)).body.dependencies[0].done).toBe(true);
  });

  test('are commented', async () => {
    const { columns } = await createProject();
    const card = await createCard('demo', columns[0].id, 'a');
    await call('POST', `/api/cards/${card.id}/comments`, { body: 'eins' });
    await call('POST', '/api/cards/DEMO-1/comments', { body: 'zwei' });
    const comments = (await call('GET', `/api/cards/${card.id}/comments`)).body.comments;
    expect(comments.map((c: { body: string }) => c.body)).toEqual(['eins', 'zwei']);
    expect(comments[0].author).toMatch(/^user:/);
    expect(events.at(-1)).toMatchObject({ type: 'card.commented', data: { card_id: card.id } });
  });

  test('only accept plain comments from outside', async () => {
    const { columns } = await createProject();
    const card = await createCard('demo', columns[0].id, 'a');
    for (const kind of ['answer', 'question', 'plan', 'summary']) {
      const response = await call('POST', `/api/cards/${card.id}/comments`, { body: 'x', kind });
      expect(response.status, kind).toBe(422);
    }
    expect((await call('GET', `/api/cards/${card.id}/comments`)).body.comments).toEqual([]);
  });

  test('are filtered', async () => {
    const { columns } = await createProject();
    await createCard('demo', columns[0].id, 'Login bauen', { labels: ['web', 'ui'] });
    await createCard('demo', columns[3].id, 'Mail', {
      kind: 'action',
      priority: 'hoch',
      assignee: 'agent:standard',
      body: 'an Max',
      labels: ['web'],
    });
    const find = async (query: string) =>
      (await call('GET', `/api/projects/demo/cards?${query}`)).body.cards.map(
        (c: { title: string }) => c.title,
      );
    expect(await find('label=web')).toHaveLength(2);
    expect(await find('label=web&label=ui')).toEqual(['Login bauen']);
    expect(await find('kind=action')).toEqual(['Mail']);
    expect(await find('priority=hoch')).toEqual(['Mail']);
    expect(await find('assignee=agent')).toEqual(['Mail']);
    expect(await find('role=waiting')).toEqual(['Mail']);
    expect(await find('q=max')).toEqual(['Mail']);
    expect(await find('q=demo-1')).toEqual(['Login bauen']);
    expect((await call('GET', '/api/cards?role=nonsense')).status).toBe(400);
  });

  test('API tokens need the write scope for changes', async () => {
    const token = (await call('POST', '/api/api-tokens', { name: 't', scopes: ['api:read'] })).body
      .secret;
    const headers = { authorization: `Bearer ${token}` };
    expect((await app.inject({ url: '/api/projects', headers })).statusCode).toBe(200);
    const write = await app.inject({
      method: 'POST',
      url: '/api/projects',
      headers,
      payload: { slug: 'x', name: 'x' },
    });
    expect(write.statusCode).toBe(403);
  });
});

test('ticket repositories resolve within the project and ambiguous references require a choice', async () => {
  const { columns } = await createProject('food');
  const add = async (name: string, slug = 'food') =>
    (
      await call('POST', '/api/projects/' + slug + '/repos', {
        provider: 'github',
        owner: 'o',
        name,
      })
    ).body.repo;
  const web = await add('food');
  const appRepo = await add('food-app');
  await createProject('other');
  const foreign = await add('private', 'other');
  const card = await createCard('food', columns[0].id, 'FOOD-41', {
    body: '8 Commits auf FOOD-APP main.',
  });
  const ref = '/api/cards/' + card.ref;
  const selected = () => runRepo(app.ctx, app.ctx.repos.cards.get(card.id)!)?.id;
  expect(selected()).toBe(appRepo.id);
  expect((await call('PATCH', ref + '/agent-config', { repo_id: foreign.id })).status).toBe(400);
  expect((await call('PATCH', ref + '/agent-config', { repo_id: web.id })).status).toBe(200);
  expect(selected()).toBe(web.id);
  await call('PATCH', ref + '/agent-config', { repo_id: null });
  expect(selected()).toBe(appRepo.id);
  await call('PATCH', ref, { body: 'food und food-app' });
  expect(selected()).toBeUndefined();
  expect((await call('POST', ref + '/runs')).status).toBe(409);
  await call('PATCH', ref + '/agent-config', { repo_id: appRepo.id });
  expect(selected()).toBe(appRepo.id);
  await call('DELETE', '/api/projects/food/repos/' + appRepo.id);
  expect(selected()).toBeUndefined();
  expect((await call('POST', ref + '/runs')).status).toBe(409);
});
