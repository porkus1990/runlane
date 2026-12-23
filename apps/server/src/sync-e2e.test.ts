/**
 * End to end over the HTTP API (SY-3b): a source with the fake connector (registered as built-in), board discovery,
 * several boards linked at once, run, local change, push, simultaneous external change, conflict, resolve.
 * The engine and registry are the real ones wired by the app (`ctx.sync`); only the external system is fake.
 */
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { fakeConnectorFactory, FakeSystem } from '@runlane/sync-sdk';
import { syncEngineOf } from './modules/sync-engine.ts';
import { syncRegistry } from './sync/registry.ts';
import { createTestApp, loginOwner } from './testing/app.ts';

const TOKEN = 'github_pat_' + 'fakeToken'.repeat(5) + 'ab12';
let app: FastifyInstance;
let cookies: Record<string, string>;
let system: FakeSystem;

beforeEach(async () => {
  app = await createTestApp();
  cookies = await loginOwner(app);
  system = new FakeSystem();
  // The app uses the real clock for `since`; the fake stamps changes just after it, so they count as new.
  let stamp = Date.now();
  system.now = () => new Date((stamp += 1000)).toISOString();
  syncRegistry(app.ctx).registerBuiltin(fakeConnectorFactory(system));
});
afterEach(async () => {
  await syncEngineOf(app.ctx)?.idle();
  await app.close();
});

async function call(method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown) {
  const response = await app.inject({
    method,
    url,
    cookies,
    ...(payload === undefined ? {} : { payload: payload as object }),
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: response.statusCode, body: response.json() as Record<string, any> };
}
const settle = () => syncEngineOf(app.ctx)!.idle();

const mapping = {
  status_field: 'status',
  statuses: [
    { external: 'open', target: { role: 'todo' } },
    { external: 'done', target: { role: 'done' } },
  ],
  fields: [
    { external: 'title', target: { field: 'title' } },
    { external: 'text', target: { field: 'text' } },
  ],
  writable: ['title', 'text', 'status'],
  protected: ['created_by'],
};

test('source, discovery, several boards, run, push, conflict and resolve over the API', async () => {
  const [boardA, boardB] = system.seedBoards(2) as [string, string];
  const itemA = system.createItem(system.boards.get(boardA)!, { title: 'A eins', status: 'open' });
  system.createItem(system.boards.get(boardA)!, { title: 'A zwei', status: 'open' });
  system.createItem(system.boards.get(boardB)!, { title: 'B eins', status: 'open' });

  // The connector is listed through the wired registry.
  const connectors = await call('GET', '/api/sync/connectors');
  expect(connectors.body['connectors'].map((c: { name: string }) => c.name)).toContain('fake');

  const connection = await call('POST', '/api/connections', {
    type: 'github',
    name: 'fake token',
    config: {},
    secret: TOKEN,
  });
  expect(connection.status).toBe(201);
  const created = await call('POST', '/api/sync/sources', {
    connector: 'fake',
    name: 'Fake system',
    config: { pageSize: 50 },
    connection_id: connection.body['connection'].id,
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const sourceId = created.body['source'].id as string;
  // A configuration the connector does not accept is refused by the registry's schema.
  const bad = await call('POST', '/api/sync/sources', {
    connector: 'fake',
    name: 'Kaputt',
    config: { pageSize: 'viel' },
  });
  expect(bad.status).toBe(400);

  // Discovery finds both boards.
  const discover = await call('POST', `/api/sync/sources/${sourceId}/discover`);
  expect(discover.status).toBe(202);
  await settle();
  const boards = (await call('GET', `/api/sync/sources/${sourceId}/boards`)).body['boards'] as {
    id: string;
    external_board_id: string;
    state: string;
  }[];
  expect(boards.map((b) => b.state)).toEqual(['proposed', 'proposed']);

  // Both boards at once: one into a new project, one into an existing one.
  const existing = await call('POST', '/api/projects', { slug: 'vorhanden', name: 'Vorhanden' });
  const idOf = (external: string) => boards.find((b) => b.external_board_id === external)!.id;
  const linked = await call('POST', `/api/sync/sources/${sourceId}/boards/link`, {
    boards: [
      {
        board_id: idOf(boardA),
        create: { name: 'Neues Projekt' },
        mapping,
        direction: 'two_way',
        conflict_rule: 'manual',
      },
      {
        board_id: idOf(boardB),
        project_id: existing.body['project'].id,
        mapping,
        direction: 'two_way',
        conflict_rule: 'manual',
      },
    ],
  });
  expect(linked.status, JSON.stringify(linked.body)).toBe(201);
  const [first, second] = linked.body['links'] as {
    link: { id: string };
    project: { id: string };
  }[];
  const projectA = first!.project.id;
  const linkA = first!.link.id;

  // Run both links: the cards appear.
  for (const entry of [first!, second!]) {
    const started = await call(
      'POST',
      `/api/projects/${entry.project.id}/sync-links/${entry.link.id}/run`,
    );
    expect(started.status).toBe(202);
    await settle();
  }
  const cardsA = (await call('GET', `/api/projects/${projectA}/cards`)).body['cards'] as {
    id: string;
    title: string;
  }[];
  expect(cardsA.map((c) => c.title).sort()).toEqual(['A eins', 'A zwei']);
  const cardsB = (await call('GET', `/api/projects/${second!.project.id}/cards`)).body['cards'];
  expect(cardsB).toHaveLength(1);
  const runs = await call('GET', `/api/projects/${projectA}/sync-links/${linkA}/runs`);
  expect(runs.body['runs'].some((r: { kind?: string }) => r.kind === 'push')).toBe(true);

  // A local change is pushed by the next run; the dry run shows it first and writes nothing.
  const cardA = cardsA.find((c) => c.title === 'A eins')!;
  expect((await call('PATCH', `/api/cards/${cardA.id}`, { title: 'A eins lokal' })).status).toBe(
    200,
  );
  const preview = await call('POST', `/api/projects/${projectA}/sync-links/${linkA}/preview`);
  expect(preview.status).toBe(200);
  expect(preview.body['changes']).toEqual([
    expect.objectContaining({ kind: 'push', fields: ['title'] }),
  ]);
  expect(system.boards.get(boardA)!.items.get(itemA.externalId)!.fields['title']).toBe('A eins');
  await call('POST', `/api/projects/${projectA}/sync-links/${linkA}/run`);
  await settle();
  expect(system.boards.get(boardA)!.items.get(itemA.externalId)!.fields['title']).toBe(
    'A eins lokal',
  );

  // Both sides change the same field before the next run: a conflict, nothing is overwritten.
  await call('PATCH', `/api/cards/${cardA.id}`, { title: 'lokal zwei' });
  system.updateItem(boardA, itemA.externalId, { title: 'extern zwei' });
  await call('POST', `/api/projects/${projectA}/sync-links/${linkA}/run`);
  await settle();
  const conflicts = await call('GET', `/api/projects/${projectA}/sync-conflicts`);
  expect(conflicts.body['conflicts']).toHaveLength(1);
  const conflict = conflicts.body['conflicts'][0] as { id: string; field: string };
  expect(conflict.field).toBe('title');
  expect(system.boards.get(boardA)!.items.get(itemA.externalId)!.fields['title']).toBe(
    'extern zwei',
  );
  expect(JSON.stringify(conflicts.body)).not.toContain('extern zwei');

  // Resolve with the local side: both sides are the same afterwards, the conflict is closed, the audit is written.
  const resolved = await call(
    'POST',
    `/api/projects/${projectA}/sync-conflicts/${conflict.id}/resolve`,
    { choice: 'local' },
  );
  expect(resolved.status, JSON.stringify(resolved.body)).toBe(200);
  expect(system.boards.get(boardA)!.items.get(itemA.externalId)!.fields['title']).toBe(
    'lokal zwei',
  );
  expect((await call('GET', `/api/cards/${cardA.id}`)).body['card'].title).toBe('lokal zwei');
  expect((await call('GET', `/api/projects/${projectA}/sync-conflicts`)).body['conflicts']).toEqual(
    [],
  );
  expect(
    app.ctx.repos.auditLog
      .listRecent(200)
      .some((entry) => entry.action === 'sync.conflict_resolved'),
  ).toBe(true);

  // Quiet afterwards: another run changes nothing on either side.
  const pushCalls = system.callCount('push');
  await call('POST', `/api/projects/${projectA}/sync-links/${linkA}/run`);
  await settle();
  expect(system.callCount('push')).toBe(pushCalls);
  expect((await call('GET', `/api/cards/${cardA.id}`)).body['card'].title).toBe('lokal zwei');
});

test('without any registered connector the source cannot be created, and the routes answer without 503', async () => {
  syncRegistry(app.ctx).unregisterBuiltin('fake');
  const response = await call('POST', '/api/sync/sources', {
    connector: 'fake',
    name: 'x',
    config: {},
  });
  expect(response.status).toBe(400);
  expect(response.body['error'].code).toBe('sync.unknown_connector');
});
