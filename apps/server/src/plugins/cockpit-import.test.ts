import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createTestApp, loginOwner } from '../testing/app.ts';

let tmp: string;
let app: FastifyInstance;
let cookies: Record<string, string>;

// A fresh server per test: each one states itself whether the plugin is on and what was imported.
beforeEach(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'runlane-cockpit-'));
  app = await createTestApp({ RUNLANE_DATA: join(tmp, 'data') });
  cookies = await loginOwner(app);
});
afterEach(async () => {
  await app.close();
  rmSync(tmp, { recursive: true, force: true });
});

const call = (method: 'GET' | 'POST', url: string, payload?: object) =>
  app.inject({ method, url, cookies, ...(payload ? { payload } : {}) });

// Invented board.
const file = (name: string, cards: object[]) => ({
  name,
  content: JSON.stringify({
    title: 'Vogelhaus',
    columns: [{ id: 'a', title: 'Technik' }],
    cards: cards.map((card) => ({ column: 'a', evidence: 'e', source: 's', ...card })),
  }),
});
const cards = [
  { id: 'v-1', title: 'Dach abdichten', wer: 'Claude' },
  { id: 'v-2', title: 'Holz kaufen', wer: 'Alex' },
];
const keys = ['vogelhaus/v-1', 'vogelhaus/v-2', 'vogelhaus/v-3'];
const files = [file('vogelhaus.json', cards)];

async function enablePlugin() {
  const origin = { source: 'builtin', location: 'personal-cockpit' };
  const { plugin } = (await call('POST', '/api/plugins/preview', origin)).json();
  await call('POST', '/api/plugins', origin);
  const enabled = await call('POST', '/api/plugins/personal-cockpit/enable', {
    digest: plugin.digest,
    permissions: plugin.permissions,
  });
  expect(enabled.json().plugin.problem).toBeNull();
}

describe('cockpit import', () => {
  test('is off until the plugin is enabled', async () => {
    const response = await call('POST', '/api/cockpit-import/preview', { files });
    expect(response.json().error.code).toBe('cockpit.disabled');

    await enablePlugin();
  });

  test('the old routes are deprecated aliases', async () => {
    await enablePlugin();
    const preview = await call('POST', '/api/cockpit-import/preview', { files });
    expect(preview.headers['deprecation']).toBe('true');
    expect(preview.headers['link']).toContain('successor-version');
    const apply = await call('POST', '/api/cockpit-import', { files, cards: [] });
    expect(apply.headers['deprecation']).toBe('true');
  });

  test('previews without creating anything', async () => {
    await enablePlugin();
    const preview = (await call('POST', '/api/cockpit-import/preview', { files })).json();
    expect(preview.boards[0]).toMatchObject({ slug: 'vogelhaus', project: 'new' });
    expect(preview.boards[0].cards.map((c: { role: string }) => c.role)).toEqual([
      'todo',
      'waiting',
    ]);
    expect(app.ctx.repos.projects.list()).toEqual([]);
  });

  test('imports once and never starts anything', async () => {
    await enablePlugin();
    const first = await call('POST', '/api/cockpit-import', { files, cards: keys });
    expect(first.json()).toEqual({ projects: 1, cards: 2, skipped: 0 });
    const again = await call('POST', '/api/cockpit-import', { files, cards: keys });
    expect(again.json()).toEqual({ projects: 0, cards: 0, skipped: 2 });

    const board = (await call('GET', '/api/projects/vogelhaus/board')).json();
    const columnOf = (title: string) => {
      const card = board.cards.find((c: { title: string }) => c.title === title);
      return board.columns.find((c: { id: string }) => c.id === card.column_id);
    };
    expect(columnOf('Dach abdichten')).toMatchObject({ role: 'todo', trigger: null });
    expect(columnOf('Holz kaufen').name).toBe('Wartet auf dich');
    expect(board.cards[0].external_ref).toMatchObject({ provider: 'cockpit' });
    await new Promise((resolve) => setImmediate(resolve));
    expect(app.ctx.repos.runs.list()).toEqual([]);
    expect(app.ctx.repos.jobs.listByType('card.entered')).toEqual([]);
  });

  test('adds only new and selected cards and avoids columns that start runs', async () => {
    await enablePlugin();
    const first = await call('POST', '/api/cockpit-import', { files, cards: keys });
    expect(first.json()).toEqual({ projects: 1, cards: 2, skipped: 0 });
    const project = app.ctx.repos.projects.findBySlug('vogelhaus')!;
    const todo = app.ctx.repos.columns.listByProject(project.id).find((c) => c.role === 'todo')!;
    app.ctx.repos.columns.update(todo.id, { trigger: { on_enter: 'start_run' } });
    const more = [
      file('vogelhaus.json', [
        ...cards,
        { id: 'v-3', title: 'Streichen' },
        { id: 'v-4', title: 'Nicht gewählt' },
      ]),
    ];
    const response = await call('POST', '/api/cockpit-import', { files: more, cards: keys });
    expect(response.json()).toEqual({ projects: 0, cards: 1, skipped: 2 });
    const card = app.ctx.repos.cards.search({}).find((c) => c.title === 'Streichen')!;
    expect(app.ctx.repos.columns.get(card.column_id)).toMatchObject({
      name: 'Bereit (Import)',
      trigger: null,
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(app.ctx.repos.runs.list()).toEqual([]);
  });
});
