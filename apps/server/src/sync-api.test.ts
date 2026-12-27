/**
 * Sync API (SY-4): every route positive and negative per role, validation, several boards and
 * sources, secrets never in answers, audit entries without contents. Engine and registry are fakes
 * (`ctx.sync`, see `sync/api-ports.ts`).
 */
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { z } from 'zod';
import { sessionCookieName } from './auth/session.ts';
import { hashToken, randomToken } from './auth/tokens.ts';
import { AppError } from './errors.ts';
import type { ConnectorInfo, SyncServices } from './sync/api-ports.ts';
import { registerSyncProfile } from './sync/profiles.ts';
import { createTestApp, loginOwner } from './testing/app.ts';

const SECRET = 'sk-test-secret-value-1234567890';

const configSchema = z.strictObject({
  repo: z.string().min(1).max(100),
  note: z.string().optional(),
});
const fakeConnector: ConnectorInfo = {
  name: 'fake-board',
  version: '1.0.0',
  title: 'Fake board',
  capabilities: ['pull', 'push'],
  configSchema: z.toJSONSchema(configSchema) as Record<string, unknown>,
  validateConfig(config) {
    const parsed = configSchema.safeParse(config);
    return parsed.success
      ? { ok: true, config: parsed.data }
      : {
          ok: false,
          issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        };
  },
};

const calls: string[] = [];

let app: FastifyInstance;
let owner: Record<string, string>;
let counter = 0;

function fakeServices(app: FastifyInstance): SyncServices {
  return {
    registry: {
      list: () => [fakeConnector],
      get: (name) => (name === fakeConnector.name ? fakeConnector : undefined),
      profile: (connector, name) =>
        connector === 'fake-board' && name === 'standard'
          ? {
              status_field: 'state',
              statuses: [{ external: 'open', target: { role: 'todo' } }],
              fields: [],
              writable: [],
              protected: ['wer'],
              allow_trigger_columns: false,
            }
          : undefined,
    },
    engine: {
      linkChanged: (linkId) => void calls.push(`changed:${linkId}`),
      runNow: async (linkId) => {
        calls.push(`run:${linkId}`);
        const link = app.ctx.repos.syncLinks.get(linkId)!;
        const run = app.ctx.repos.syncRuns.start(
          { source_id: link.source_id, link_id: linkId, kind: 'pull' },
          new Date().toISOString(),
        );
        return { runId: run.id };
      },
      previewLink: async (linkId, { limit }) => {
        calls.push(`preview:${linkId}:${limit}`);
        return {
          changes: Array.from({ length: 300 }, (_, n) => ({
            kind: 'create' as const,
            external_id: `x${n}`,
            title: 'T'.repeat(500),
            fields: ['title'],
          })),
          total: 300,
          truncated: false,
        };
      },
      discover: async (sourceId) => {
        calls.push(`discover:${sourceId}`);
        return { runId: 'run-fake' };
      },
      conflictValues: async (conflictId) => {
        calls.push(`values:${conflictId}`);
        return {
          field: 'title',
          local: 'unser Wert',
          external: 'externer Wert',
          external_error: null,
        };
      },
      cardHints: async (projectId, cardId) => {
        calls.push(`hints:${projectId}:${cardId}`);
        return { hints: [], unsent: [], source: null };
      },
      resolveHints: async (projectId, cardId, hints, choice, actor) => {
        calls.push(`hints-resolve:${cardId}:${hints.length}:${choice}:${actor.split(':')[0]}`);
        return { resolved: hints.length };
      },
      resolveConflict: async (conflictId, choice, actor) => {
        calls.push(`resolve:${conflictId}:${choice}:${actor.split(':')[0]}`);
        app.ctx.repos.syncConflicts.resolve(conflictId, choice, new Date().toISOString());
      },
    },
  };
}

beforeAll(async () => {
  app = await createTestApp();
  app.ctx.sync = fakeServices(app);
  owner = await loginOwner(app);
});
afterAll(() => app.close());

const session = (userId: string) => {
  const secret = randomToken('s_');
  app.ctx.repos.sessions.create({
    user_id: userId,
    token_hash: hashToken(secret),
    expires_at: new Date(Date.now() + 600_000).toISOString(),
  });
  return { [sessionCookieName(app.ctx)]: secret };
};
const bearer = (scopes: ('api:read' | 'api:write')[], project_id: string | null) => {
  const secret = randomToken('rl_');
  app.ctx.repos.apiTokens.create({
    name: 'sync-test',
    scopes,
    project_id,
    expires_at: null,
    hash: hashToken(secret),
  });
  return { authorization: 'Bearer ' + secret };
};

async function call(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  who: { cookies?: Record<string, string>; headers?: Record<string, string> },
  payload?: unknown,
) {
  const reply = await app.inject({
    method,
    url,
    ...(who.cookies ? { cookies: who.cookies } : {}),
    ...(who.headers ? { headers: who.headers } : {}),
    ...(payload === undefined ? {} : { payload: payload as object }),
  });
  return { status: reply.statusCode, body: reply.body ? reply.json() : null, text: reply.body };
}

interface World {
  project: { id: string; slug: string };
  other: { id: string; slug: string };
  roles: Record<'lead' | 'developer' | 'reviewer' | 'viewer', { cookies: Record<string, string> }>;
  foreignLead: { cookies: Record<string, string> };
  tokenRead: { headers: Record<string, string> };
  tokenWrite: { headers: Record<string, string> };
  globalWrite: { headers: Record<string, string> };
}

async function newProject(name: string) {
  const slug = `${name}-${++counter}`;
  const reply = await call('POST', '/api/projects', { cookies: owner }, { slug, name: slug });
  return { id: reply.body.project.id as string, slug };
}

async function world(): Promise<World> {
  const project = await newProject('sy4');
  const other = await newProject('sy4-other');
  const roles = {} as World['roles'];
  for (const role of ['lead', 'developer', 'reviewer', 'viewer'] as const) {
    const user = app.ctx.repos.users.create({
      role: 'member',
      email: `${role}-${++counter}@example.org`,
      name: role,
      password_hash: 'unused',
      passkeys: [],
    });
    app.ctx.repos.access.members.create({ user_id: user.id, project_id: project.id, role });
    roles[role] = { cookies: session(user.id) };
  }
  const foreign = app.ctx.repos.users.create({
    role: 'member',
    email: `foreign-${++counter}@example.org`,
    name: 'foreign',
    password_hash: 'unused',
    passkeys: [],
  });
  app.ctx.repos.access.members.create({ user_id: foreign.id, project_id: other.id, role: 'lead' });
  return {
    project,
    other,
    roles,
    foreignLead: { cookies: session(foreign.id) },
    tokenRead: { headers: bearer(['api:read'], project.id) },
    tokenWrite: { headers: bearer(['api:write'], project.id) },
    globalWrite: { headers: bearer(['api:write'], null) },
  };
}

const O = () => ({ cookies: owner });

async function makeSource(extra: Record<string, unknown> = {}) {
  const reply = await call('POST', '/api/sync/sources', O(), {
    connector: 'fake-board',
    name: `Quelle ${++counter}`,
    config: { repo: 'org/repo' },
    ...extra,
  });
  expect(reply.status, reply.text).toBe(201);
  return reply.body.source as { id: string };
}

/** Boards are normally found by discovery (SY-3); here they are inserted directly. */
function makeBoard(sourceId: string, name = `Board ${++counter}`) {
  return app.ctx.repos.syncBoards.create({
    source_id: sourceId,
    external_board_id: `ext-${counter}-${name}`,
    name,
    last_seen_at: new Date().toISOString(),
    state: 'proposed',
  });
}

function connection(config: Record<string, unknown> = {}, status?: 'error') {
  const row = app.ctx.repos.connections.create({ type: 'github', name: 'c', config });
  if (status) app.ctx.repos.connections.update(row.id, { status });
  return row;
}

const auditOf = (action: string) =>
  app.ctx.repos.auditLog.list().filter((entry) => entry.action === action);

describe('connectors', () => {
  test('every logged-in account sees name, version, capabilities and the JSON schema', async () => {
    const w = await world();
    for (const who of [{ cookies: owner }, w.roles.viewer, w.tokenRead, w.globalWrite]) {
      const reply = await call('GET', '/api/sync/connectors', who);
      expect(reply.status).toBe(200);
      expect(reply.body.connectors).toEqual([
        expect.objectContaining({
          name: 'fake-board',
          version: '1.0.0',
          capabilities: ['pull', 'push'],
          config_schema: expect.objectContaining({ type: 'object' }),
          profiles: [],
        }),
      ]);
    }
    expect((await call('GET', '/api/sync/connectors', {})).status).toBe(401);
  });

  test('names the stored profiles of a connector', async () => {
    // Profiles cannot be unregistered: use a server of its own so that no other test sees them.
    const shared = { app, owner };
    app = await createTestApp();
    try {
      app.ctx.sync = fakeServices(app);
      owner = await loginOwner(app);
      registerSyncProfile(app.ctx, 'fake-board', 'zweit', {});
      registerSyncProfile(app.ctx, 'fake-board', 'erst', {});
      registerSyncProfile(app.ctx, 'other', 'fremd', {});
      const reply = await call('GET', '/api/sync/connectors', { cookies: owner });
      expect(reply.body.connectors[0].profiles).toEqual(['erst', 'zweit']);
    } finally {
      await app.close();
      ({ app, owner } = shared);
    }
  });

  test('is also served under /api/v1', async () => {
    expect((await call('GET', '/api/v1/sync/connectors', O())).status).toBe(200);
    expect((await call('GET', '/api/v1/sync/sources', O())).status).toBe(200);
  });
});

describe('sources: owner only', () => {
  test('owner creates, reads, changes and deletes a source', async () => {
    const created = await makeSource({ schedule: '*/15 * * * *', new_boards: 'ignore' });
    const id = created.id;
    const read = await call('GET', `/api/sync/sources/${id}`, O());
    expect(read.body.source).toMatchObject({
      connector: 'fake-board',
      config: { repo: 'org/repo' },
      new_boards: 'ignore',
      status: 'active',
    });
    expect((await call('GET', '/api/sync/sources', O())).body.sources.length).toBeGreaterThan(0);
    const patched = await call('PATCH', `/api/sync/sources/${id}`, O(), {
      name: 'Neu',
      config: { repo: 'org/other' },
      status: 'paused',
    });
    expect(patched.body.source).toMatchObject({
      name: 'Neu',
      config: { repo: 'org/other' },
      status: 'paused',
    });
    expect((await call('DELETE', `/api/sync/sources/${id}`, O())).status).toBe(204);
    expect((await call('GET', `/api/sync/sources/${id}`, O())).body.error.code).toBe(
      'sync.source_not_found',
    );
    expect(auditOf('sync.source_created').length).toBeGreaterThan(0);
    expect(auditOf('sync.source_deleted').at(-1)?.details).toMatchObject({ links: 0 });
  });

  test('lead, developer, reviewer, viewer and every token are refused', async () => {
    const w = await world();
    const source = await makeSource();
    const who = [
      w.roles.lead,
      w.roles.developer,
      w.roles.reviewer,
      w.roles.viewer,
      w.tokenRead,
      w.tokenWrite,
      w.globalWrite,
      w.foreignLead,
    ];
    const routes: ['GET' | 'POST' | 'PATCH' | 'DELETE', string, unknown?][] = [
      ['GET', '/api/sync/sources'],
      ['POST', '/api/sync/sources', { connector: 'fake-board', name: 'x', config: { repo: 'a' } }],
      ['GET', `/api/sync/sources/${source.id}`],
      ['PATCH', `/api/sync/sources/${source.id}`, { name: 'x' }],
      ['DELETE', `/api/sync/sources/${source.id}`],
      ['GET', `/api/sync/sources/${source.id}/boards`],
      ['POST', `/api/sync/sources/${source.id}/discover`, {}],
      ['POST', `/api/sync/sources/${source.id}/boards/link`, { boards: [] }],
      ['POST', `/api/sync/sources/${source.id}/boards/x/ignore`, {}],
    ];
    // `calls` is shared by the whole file: only look at what this test causes.
    const callsBefore = calls.length;
    for (const caller of who) {
      for (const [method, url, body] of routes) {
        const reply = await call(method, url, caller, body ?? {});
        expect(reply.status, `${method} ${url}`).toBe(403);
        expect(reply.body.error.code).toBe('auth.forbidden');
      }
    }
    expect(calls.slice(callsBefore).filter((c) => c.startsWith('discover:'))).toEqual([]);
    // Still there.
    expect((await call('GET', `/api/sync/sources/${source.id}`, O())).status).toBe(200);
  });

  test('anonymous callers get 401', async () => {
    expect((await call('GET', '/api/sync/sources', {})).status).toBe(401);
  });

  test('validation: unknown connector, wrong configuration, unknown fields, connection, schedule', async () => {
    const base = { name: 'x', config: { repo: 'a' } };
    const post = (extra: Record<string, unknown>) =>
      call('POST', '/api/sync/sources', O(), { connector: 'fake-board', ...base, ...extra });
    expect((await post({ connector: 'nope' })).body.error.code).toBe('sync.unknown_connector');
    const wrong = await post({ config: { repo: 'a', extra: 1 } });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error.code).toBe('sync.invalid_config');
    expect((await post({ config: {} })).body.error.code).toBe('sync.invalid_config');
    expect((await post({ unknown_field: 1 })).body.error.code).toBe('common.validation');
    expect((await post({ name: '' })).body.error.code).toBe('common.validation');
    expect((await post({ new_boards: 'maybe' })).status).toBe(400);
    expect((await post({ connection_id: '01JF0000000000000000000000' })).body.error.code).toBe(
      'sync.connection_not_found',
    );
    expect((await post({ schedule: 'not a cron' })).body.error.code).toBe('sync.invalid_schedule');
    expect((await post({ connection_id: connection({}, 'error').id })).body.error.code).toBe(
      'sync.connection_unusable',
    );
    expect(
      (await post({ connection_id: connection({ use_for_runs: 'none' }).id })).body.error.code,
    ).toBe('sync.connection_unusable');
    expect((await post({ connection_id: connection().id })).status).toBe(201);
  });

  test('secrets never appear in answers or audit entries', async () => {
    const created = await call('POST', '/api/connections', O(), {
      type: 'github',
      name: 'k',
      config: {},
      secret: SECRET,
    });
    expect(created.status).toBe(201);
    const connectionId = created.body.connection.id as string;
    // Even a pasted secret in the (non-secret) config comes back redacted.
    const source = await call('POST', '/api/sync/sources', O(), {
      connector: 'fake-board',
      name: 'mit Geheimnis',
      config: { repo: 'a/b', note: `token ${SECRET}` },
      connection_id: connectionId,
    });
    expect(source.status).toBe(201);
    const id = source.body.source.id as string;
    const board = makeBoard(id);
    const pieces = [
      source.text,
      (await call('GET', '/api/sync/sources', O())).text,
      (await call('GET', `/api/sync/sources/${id}`, O())).text,
      (await call('GET', `/api/sync/sources/${id}/boards`, O())).text,
      (await call('PATCH', `/api/sync/sources/${id}`, O(), { name: 'n2' })).text,
      JSON.stringify(auditOf('sync.source_created')),
      JSON.stringify(board),
    ];
    for (const piece of pieces) expect(piece).not.toContain(SECRET);
    expect(source.body.source.connection_id).toBe(connectionId);
    expect(source.body.source).not.toHaveProperty('secret');
  });

  test('changing the connection checks the projects that already sync from the source', async () => {
    const w = await world();
    const restricted = connection({ use_for_runs: 'projects', run_projects: [w.other.id] });
    const source = await makeSource();
    const board = makeBoard(source.id);
    expect(
      (
        await call('POST', `/api/sync/sources/${source.id}/boards/link`, O(), {
          boards: [{ board_id: board.id, project_id: w.project.id }],
        })
      ).status,
    ).toBe(201);
    const reply = await call('PATCH', `/api/sync/sources/${source.id}`, O(), {
      connection_id: restricted.id,
    });
    expect(reply.body.error.code).toBe('sync.connection_unusable');
  });
});

describe('boards of a source', () => {
  test('lists boards with state and links, with paging and state filter', async () => {
    const source = await makeSource();
    const boards = [1, 2, 3].map((n) => makeBoard(source.id, `B${n}`));
    app.ctx.repos.syncBoards.setState(boards[2]!.id, 'ignored');
    const first = await call('GET', `/api/sync/sources/${source.id}/boards?limit=2`, O());
    expect(first.body.boards).toHaveLength(2);
    expect(first.body.next_cursor).toBeTruthy();
    const second = await call(
      'GET',
      `/api/sync/sources/${source.id}/boards?limit=2&cursor=${first.body.next_cursor}`,
      O(),
    );
    expect(second.body.boards).toHaveLength(1);
    expect(second.body.next_cursor).toBeNull();
    const ignored = await call('GET', `/api/sync/sources/${source.id}/boards?state=ignored`, O());
    expect(ignored.body.boards.map((b: { name: string }) => b.name)).toEqual(['B3']);
    expect((await call('GET', `/api/sync/sources/${source.id}/boards?state=x`, O())).status).toBe(
      400,
    );
  });

  test('discover starts the engine and returns the run id', async () => {
    const source = await makeSource();
    const reply = await call('POST', `/api/sync/sources/${source.id}/discover`, O(), {});
    expect(reply.status).toBe(202);
    expect(reply.body.run_id).toBe('run-fake');
    expect(calls).toContain(`discover:${source.id}`);
    expect((await call('POST', '/api/sync/sources/nope/discover', O(), {})).body.error.code).toBe(
      'sync.source_not_found',
    );
  });

  test('ignore marks a board; a linked board cannot be ignored; foreign board is not found', async () => {
    const w = await world();
    const a = await makeSource();
    const b = await makeSource();
    const boardA = makeBoard(a.id);
    const boardB = makeBoard(b.id);
    const ok = await call('POST', `/api/sync/sources/${a.id}/boards/${boardA.id}/ignore`, O(), {});
    expect(ok.body.board.state).toBe('ignored');
    expect(
      (await call('POST', `/api/sync/sources/${a.id}/boards/${boardB.id}/ignore`, O(), {})).body
        .error.code,
    ).toBe('sync.board_not_found');
    const linked = makeBoard(a.id);
    await call('POST', `/api/sync/sources/${a.id}/boards/link`, O(), {
      boards: [{ board_id: linked.id, project_id: w.project.id }],
    });
    const refused = await call(
      'POST',
      `/api/sync/sources/${a.id}/boards/${linked.id}/ignore`,
      O(),
      {},
    );
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('sync.board_linked');
  });

  test('without engine and registry the routes that need them answer 503', async () => {
    const solo = await createTestApp();
    try {
      const cookies = await loginOwner(solo);
      // The app wires the engine and the registry itself (SY-3b); take them away to see the fallback.
      delete solo.ctx.sync;
      const get = await solo.inject({ url: '/api/sync/connectors', cookies });
      expect(get.json().connectors).toEqual([]);
      const post = await solo.inject({
        method: 'POST',
        url: '/api/sync/sources',
        cookies,
        payload: { connector: 'fake-board', name: 'x', config: {} },
      });
      expect(post.statusCode).toBe(503);
      expect(post.json().error.code).toBe('sync.unavailable');
    } finally {
      await solo.close();
    }
  });
});

describe('linking several boards at once', () => {
  test('existing and new projects in one request, with default columns and audit', async () => {
    const w = await world();
    const source = await makeSource();
    const [b1, b2, b3] = [makeBoard(source.id), makeBoard(source.id), makeBoard(source.id)];
    const before = app.ctx.repos.projects.list().length;
    const reply = await call('POST', `/api/sync/sources/${source.id}/boards/link`, O(), {
      boards: [
        {
          board_id: b1!.id,
          project_id: w.project.id,
          direction: 'two_way',
          conflict_rule: 'latest_wins',
        },
        { board_id: b2!.id, create: { name: 'Neues Projekt Eins' }, profile: 'standard' },
        { board_id: b3!.id, create: { name: 'Neues Projekt Zwei', slug: `zwei-${++counter}` } },
      ],
    });
    expect(reply.status, reply.text).toBe(201);
    expect(reply.body.links).toHaveLength(3);
    expect(app.ctx.repos.projects.list().length).toBe(before + 2);
    const [l1, l2, l3] = reply.body.links;
    expect(l1.project).toMatchObject({ id: w.project.id, created: false });
    expect(l1.link).toMatchObject({ direction: 'two_way', conflict_rule: 'latest_wins' });
    expect(l2.project.created).toBe(true);
    expect(l2.project.slug).toMatch(/^neues-projekt-eins/);
    expect(l2.link.mapping.statuses).toHaveLength(1);
    expect(l2.link).toMatchObject({ direction: 'import', conflict_rule: 'runlane_leads' });
    expect(l3.project.created).toBe(true);
    const columns = app.ctx.repos.columns.listByProject(l2.project.id);
    expect(columns.length).toBe(6);
    for (const board of [b1!, b2!, b3!]) {
      expect(app.ctx.repos.syncBoards.get(board.id)?.state).toBe('linked');
    }
    const audits = auditOf('sync.link_created').filter((e) =>
      [l1, l2, l3].some((l) => l.link.id === e.target),
    );
    expect(audits).toHaveLength(3);
    // No names or titles in the audit details.
    expect(JSON.stringify(audits)).not.toContain('Neues Projekt');
    const listed = await call('GET', `/api/sync/sources/${source.id}/boards`, O());
    expect(listed.body.boards.every((b: { state: string }) => b.state === 'linked')).toBe(true);
  });

  test('is atomic: one bad entry creates nothing', async () => {
    const w = await world();
    const source = await makeSource();
    const other = await makeSource();
    const good = makeBoard(source.id);
    const foreign = makeBoard(other.id);
    const before = app.ctx.repos.projects.list().length;
    const reply = await call('POST', `/api/sync/sources/${source.id}/boards/link`, O(), {
      boards: [
        { board_id: good.id, create: { name: 'Sollte nicht entstehen' } },
        { board_id: foreign.id, project_id: w.project.id },
      ],
    });
    expect(reply.status).toBe(404);
    expect(reply.body.error.code).toBe('sync.board_not_found');
    expect(app.ctx.repos.projects.list().length).toBe(before);
    expect(app.ctx.repos.syncLinks.listBySource(source.id)).toHaveLength(0);
    expect(app.ctx.repos.syncBoards.get(good.id)?.state).toBe('proposed');
  });

  test('an already existing link is found before any project is created', async () => {
    const w = await world();
    const source = await makeSource();
    const good = makeBoard(source.id);
    const clash = makeBoard(source.id);
    // Second entry links an already linked pair: rejected before any write.
    await call('POST', `/api/sync/sources/${source.id}/boards/link`, O(), {
      boards: [{ board_id: clash.id, project_id: w.project.id }],
    });
    const before = app.ctx.repos.projects.list().length;
    const reply = await call('POST', `/api/sync/sources/${source.id}/boards/link`, O(), {
      boards: [
        { board_id: good.id, create: { name: 'Nur wenn alles passt' } },
        { board_id: clash.id, project_id: w.project.id },
      ],
    });
    expect(reply.status).toBe(409);
    expect(reply.body.error.code).toBe('sync.link_exists');
    expect(app.ctx.repos.projects.list().length).toBe(before);
  });

  test('rejects duplicates, bad input, unknown projects and profiles, taken slugs', async () => {
    const w = await world();
    const source = await makeSource();
    const board = makeBoard(source.id);
    const post = (boards: unknown[]) =>
      call('POST', `/api/sync/sources/${source.id}/boards/link`, O(), { boards });
    expect((await post([])).status).toBe(400);
    expect((await post([{ board_id: board.id }])).body.error.code).toBe('common.validation');
    expect(
      (await post([{ board_id: board.id, project_id: w.project.id, create: { name: 'x' } }]))
        .status,
    ).toBe(400);
    expect(
      (
        await post([
          { board_id: board.id, project_id: w.project.id, profile: 'standard', mapping: {} },
        ])
      ).status,
    ).toBe(400);
    expect(
      (
        await post([
          { board_id: board.id, project_id: w.project.id },
          { board_id: board.id, project_id: w.other.id },
        ])
      ).body.error.code,
    ).toBe('sync.duplicate_board');
    expect((await post([{ board_id: board.id, project_id: 'gibts-nicht' }])).body.error.code).toBe(
      'sync.project_not_found',
    );
    expect(
      (await post([{ board_id: board.id, project_id: w.project.id, profile: 'nope' }])).body.error
        .code,
    ).toBe('sync.unknown_profile');
    expect(
      (await post([{ board_id: board.id, create: { name: 'x', slug: w.project.slug } }])).body.error
        .code,
    ).toBe('board.slug_taken');
    expect(
      (await post([{ board_id: board.id, project_id: w.project.id, unknown: 1 }])).status,
    ).toBe(400);
    const tooMany = Array.from({ length: 51 }, () => ({
      board_id: board.id,
      project_id: w.project.id,
    }));
    expect((await post(tooMany)).status).toBe(400);
  });

  test('a restricted connection key blocks new projects and projects outside its list', async () => {
    const w = await world();
    const restricted = connection({ use_for_runs: 'projects', run_projects: [w.project.id] });
    const source = await makeSource({ connection_id: restricted.id });
    const b1 = makeBoard(source.id);
    const b2 = makeBoard(source.id);
    const post = (entry: Record<string, unknown>) =>
      call('POST', `/api/sync/sources/${source.id}/boards/link`, O(), { boards: [entry] });
    expect((await post({ board_id: b1.id, project_id: w.other.id })).body.error.code).toBe(
      'sync.connection_unusable',
    );
    expect((await post({ board_id: b1.id, create: { name: 'Neu' } })).body.error.code).toBe(
      'sync.connection_unusable',
    );
    expect((await post({ board_id: b2.id, project_id: w.project.id })).status).toBe(201);
  });

  test('two sources feed one project; two boards of one source feed one project', async () => {
    const w = await world();
    const a = await makeSource();
    const b = await makeSource();
    const boards = [makeBoard(a.id), makeBoard(a.id), makeBoard(b.id)];
    for (const [source, board] of [
      [a, boards[0]!],
      [a, boards[1]!],
      [b, boards[2]!],
    ] as const) {
      const reply = await call('POST', `/api/sync/sources/${source.id}/boards/link`, O(), {
        boards: [{ board_id: board.id, project_id: w.project.id }],
      });
      expect(reply.status, reply.text).toBe(201);
    }
    const links = await call('GET', `/api/projects/${w.project.slug}/sync-links`, w.roles.viewer);
    expect(links.body.links).toHaveLength(3);
    expect(new Set(links.body.links.map((l: { source: { id: string } }) => l.source.id)).size).toBe(
      2,
    );
  });
});

describe('links of a project', () => {
  async function setup() {
    const w = await world();
    const source = await makeSource();
    const board = makeBoard(source.id);
    return { w, source, board };
  }

  test('lead creates, changes, reads and removes a link; the owner may too', async () => {
    const { w, board } = await setup();
    const base = `/api/projects/${w.project.slug}/sync-links`;
    const created = await call('POST', base, w.roles.lead, {
      board_id: board.id,
      direction: 'two_way',
      mapping: {
        status_field: 'state',
        statuses: [{ external: 'open', target: { role: 'todo' } }],
        protected: ['wer'],
      },
    });
    expect(created.status, created.text).toBe(201);
    const id = created.body.link.id as string;
    expect(created.body.link).toMatchObject({
      direction: 'two_way',
      conflict_rule: 'runlane_leads',
      status: 'active',
      open_conflicts: 0,
      project_id: w.project.id,
    });
    expect((await call('GET', `${base}/${id}`, w.roles.viewer)).body.link.id).toBe(id);
    const patched = await call('PATCH', `${base}/${id}`, w.roles.lead, {
      conflict_rule: 'external_wins',
      status: 'paused',
    });
    expect(patched.body.link).toMatchObject({ conflict_rule: 'external_wins', status: 'paused' });
    expect((await call('DELETE', `${base}/${id}`, w.roles.lead)).status).toBe(204);
    expect(app.ctx.repos.syncBoards.get(board.id)?.state).toBe('proposed');
    expect((await call('GET', `${base}/${id}`, w.roles.lead)).body.error.code).toBe(
      'sync.link_not_found',
    );
    // Owner works as well and is not limited to a project role.
    expect((await call('POST', base, O(), { board_id: board.id })).status).toBe(201);
    for (const action of ['sync.link_created', 'sync.link_updated', 'sync.link_deleted']) {
      expect(auditOf(action).length, action).toBeGreaterThan(0);
    }
  });

  test('developer, reviewer, viewer, project tokens and foreign leads cannot change links', async () => {
    const { w, board } = await setup();
    const base = `/api/projects/${w.project.slug}/sync-links`;
    const link = (await call('POST', base, O(), { board_id: board.id })).body.link.id as string;
    const callers = [
      w.roles.developer,
      w.roles.reviewer,
      w.roles.viewer,
      w.tokenRead,
      w.tokenWrite,
      w.foreignLead,
    ];
    const routes: ['POST' | 'PATCH' | 'DELETE' | 'GET', string][] = [
      ['POST', base],
      ['PATCH', `${base}/${link}`],
      ['DELETE', `${base}/${link}`],
      ['POST', `${base}/${link}/preview`],
      ['POST', `${base}/${link}/run`],
      ['GET', `/api/projects/${w.project.slug}/sync-conflicts`],
      ['POST', `/api/projects/${w.project.slug}/sync-conflicts/x/resolve`],
      ['GET', `/api/projects/${w.project.slug}/sync-conflicts/x/values`],
      ['GET', `/api/projects/${w.project.slug}/sync-hints`],
      ['GET', `/api/projects/${w.project.slug}/sync-hints/x`],
      ['POST', `/api/projects/${w.project.slug}/sync-hints/x/resolve`],
    ];
    for (const caller of callers) {
      for (const [method, url] of routes) {
        const reply = await call(method, url, caller, method === 'GET' ? undefined : {});
        expect(reply.status, `${method} ${url}`).toBe(403);
        expect(reply.body.error.code).toBe('auth.forbidden');
      }
    }
    expect(calls.filter((c) => c.endsWith(link) && c.startsWith('run:'))).toHaveLength(0);
  });

  test('reading the list and the runs: every member and project token, not foreign accounts', async () => {
    const { w, board } = await setup();
    const base = `/api/projects/${w.project.slug}/sync-links`;
    const link = (await call('POST', base, O(), { board_id: board.id })).body.link.id as string;
    for (const who of [
      w.roles.lead,
      w.roles.developer,
      w.roles.reviewer,
      w.roles.viewer,
      w.tokenRead,
      w.tokenWrite,
    ]) {
      expect((await call('GET', base, who)).status).toBe(200);
      expect((await call('GET', `${base}/${link}/runs`, who)).status).toBe(200);
    }
    for (const who of [w.foreignLead]) {
      expect((await call('GET', base, who)).status).toBe(403);
      expect((await call('GET', `${base}/${link}/runs`, who)).status).toBe(403);
    }
    expect((await call('GET', base, {})).status).toBe(401);
  });

  test('validation: foreign board, duplicate link, wrong project, bad mapping, unknown fields', async () => {
    const { w, board } = await setup();
    const base = `/api/projects/${w.project.slug}/sync-links`;
    expect(
      (await call('POST', base, w.roles.lead, { board_id: '01JF0000000000000000000000' })).body
        .error.code,
    ).toBe('sync.board_not_found');
    expect((await call('POST', base, w.roles.lead, {})).status).toBe(400);
    expect(
      (await call('POST', base, w.roles.lead, { board_id: board.id, mapping: { statuses: 'x' } }))
        .status,
    ).toBe(400);
    expect((await call('POST', base, w.roles.lead, { board_id: board.id, extra: 1 })).status).toBe(
      400,
    );
    expect(
      (await call('POST', base, w.roles.lead, { board_id: board.id, profile: 'nope' })).body.error
        .code,
    ).toBe('sync.unknown_profile');
    const ok = await call('POST', base, w.roles.lead, { board_id: board.id, profile: 'standard' });
    expect(ok.status).toBe(201);
    expect(ok.body.link.mapping.protected).toEqual(['wer']);
    expect((await call('POST', base, w.roles.lead, { board_id: board.id })).body.error.code).toBe(
      'sync.link_exists',
    );
    // A link of another project is not reachable through this project.
    const otherBase = `/api/projects/${w.other.slug}/sync-links`;
    expect(
      (await call('PATCH', `${otherBase}/${ok.body.link.id}`, O(), { status: 'paused' })).body.error
        .code,
    ).toBe('sync.link_not_found');
    const unknownColumn = await call('POST', otherBase, O(), {
      board_id: makeBoard(board.source_id).id,
      mapping: {
        statuses: [{ external: 'a', target: { column_id: '01JF0000000000000000000000' } }],
      },
    });
    expect(unknownColumn.body.error.code).toBe('sync.unknown_column');
  });

  test('trigger columns: refused by default, allowed only by the owner, with audit', async () => {
    const { w, source } = await setup();
    const base = `/api/projects/${w.project.slug}/sync-links`;
    const running = { statuses: [{ external: 'doing', target: { role: 'running' } }] };
    const b1 = makeBoard(source.id);
    const b2 = makeBoard(source.id);
    const b3 = makeBoard(source.id);
    // Lead: mapping on a trigger column is refused.
    expect(
      (await call('POST', base, w.roles.lead, { board_id: b1.id, mapping: running })).body.error
        .code,
    ).toBe('sync.trigger_column_forbidden');
    // Lead cannot approve it either.
    const approve = { ...running, allow_trigger_columns: true };
    const refused = await call('POST', base, w.roles.lead, { board_id: b1.id, mapping: approve });
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('sync.owner_required');
    // The flag alone (without a trigger target) is the owner's switch as well.
    expect(
      (
        await call('POST', base, w.roles.lead, {
          board_id: b1.id,
          mapping: { allow_trigger_columns: true },
        })
      ).status,
    ).toBe(403);
    // Owner may.
    const before = auditOf('sync.trigger_columns_allowed').length;
    const ok = await call('POST', base, O(), { board_id: b2.id, mapping: approve });
    expect(ok.status, ok.text).toBe(201);
    expect(auditOf('sync.trigger_columns_allowed').length).toBe(before + 1);
    // PATCH: a lead cannot switch it on for an existing link; the owner can, and it is audited.
    const plain = (await call('POST', base, w.roles.lead, { board_id: b3.id })).body.link
      .id as string;
    expect(
      (await call('PATCH', `${base}/${plain}`, w.roles.lead, { mapping: approve })).body.error.code,
    ).toBe('sync.owner_required');
    expect(
      (await call('PATCH', `${base}/${plain}`, w.roles.lead, { mapping: running })).body.error.code,
    ).toBe('sync.trigger_column_forbidden');
    expect((await call('PATCH', `${base}/${plain}`, O(), { mapping: approve })).status).toBe(200);
    expect(auditOf('sync.trigger_columns_allowed').length).toBe(before + 2);
    // A global token is not "the owner" for this switch.
    const b4 = makeBoard(source.id);
    expect(
      (await call('POST', base, w.globalWrite, { board_id: b4.id, mapping: approve })).body.error
        .code,
    ).toBe('sync.owner_required');
  });

  test('a column by id works if it belongs to the project and has no trigger', async () => {
    const { w, source } = await setup();
    const base = `/api/projects/${w.project.slug}/sync-links`;
    const columns = app.ctx.repos.columns.listByProject(w.project.id);
    const plain = columns.find((c) => c.trigger === null)!;
    const trigger = columns.find((c) => c.trigger !== null)!;
    const ok = await call('POST', base, O(), {
      board_id: makeBoard(source.id).id,
      mapping: { statuses: [{ external: 'a', target: { column_id: plain.id } }] },
    });
    expect(ok.status).toBe(201);
    const bad = await call('POST', base, O(), {
      board_id: makeBoard(source.id).id,
      mapping: { statuses: [{ external: 'a', target: { column_id: trigger.id } }] },
    });
    expect(bad.body.error.code).toBe('sync.trigger_column_forbidden');
  });

  test('the connection must be released for the project', async () => {
    const w = await world();
    const restricted = connection({ use_for_runs: 'projects', run_projects: [w.other.id] });
    const source = await makeSource({ connection_id: restricted.id });
    const board = makeBoard(source.id);
    const reply = await call('POST', `/api/projects/${w.project.slug}/sync-links`, w.roles.lead, {
      board_id: board.id,
    });
    expect(reply.body.error.code).toBe('sync.connection_unusable');
  });
});

describe('dry run, run now, runs and conflicts', () => {
  async function linked() {
    const w = await world();
    const source = await makeSource();
    const board = makeBoard(source.id);
    const base = `/api/projects/${w.project.slug}/sync-links`;
    const link = (await call('POST', base, O(), { board_id: board.id })).body.link.id as string;
    return { w, base, link, source };
  }

  test('preview is bounded, shortened, and writes nothing', async () => {
    const { w, base, link } = await linked();
    const cardsBefore = app.ctx.repos.cards.list().length;
    const reply = await call('POST', `${base}/${link}/preview`, w.roles.lead, {});
    expect(reply.status).toBe(200);
    expect(reply.body.changes).toHaveLength(200);
    expect(reply.body.total).toBe(300);
    expect(reply.body.truncated).toBe(true);
    expect(reply.body.changes[0].title.length).toBe(200);
    expect(reply.body.changes[0]).toMatchObject({ kind: 'create', fields: ['title'] });
    expect(calls).toContain(`preview:${link}:200`);
    expect(app.ctx.repos.cards.list().length).toBe(cardsBefore);
  });

  test('run starts the engine and returns the run id; a paused link is refused', async () => {
    const { w, base, link } = await linked();
    const reply = await call('POST', `${base}/${link}/run`, w.roles.lead, {});
    expect(reply.status).toBe(202);
    expect(typeof reply.body.run_id).toBe('string');
    expect(calls).toContain(`run:${link}`);
    await call('PATCH', `${base}/${link}`, w.roles.lead, { status: 'paused' });
    const paused = await call('POST', `${base}/${link}/run`, w.roles.lead, {});
    expect(paused.status).toBe(409);
    expect(paused.body.error.code).toBe('sync.link_paused');
    expect(auditOf('sync.run_requested').length).toBeGreaterThan(0);
  });

  test('runs are listed newest first with a cursor, for every member', async () => {
    const { w, base, link, source } = await linked();
    for (let n = 0; n < 5; n += 1) {
      const run = app.ctx.repos.syncRuns.start(
        { source_id: source.id, link_id: link, kind: 'pull' },
        new Date().toISOString(),
      );
      app.ctx.repos.syncRuns.finish(
        run.id,
        { status: 'succeeded', counts: { created: n } },
        new Date().toISOString(),
      );
    }
    const first = await call('GET', `${base}/${link}/runs?limit=2`, w.roles.viewer);
    expect(first.body.runs).toHaveLength(2);
    expect(first.body.next_cursor).toBeTruthy();
    expect(first.body.runs[0]).toMatchObject({ kind: 'pull', status: 'succeeded' });
    const ids = new Set<string>(first.body.runs.map((r: { id: string }) => r.id));
    let cursor = first.body.next_cursor as string | null;
    while (cursor) {
      const next = await call(
        'GET',
        `${base}/${link}/runs?limit=2&cursor=${cursor}`,
        w.roles.viewer,
      );
      for (const r of next.body.runs as { id: string }[]) ids.add(r.id);
      cursor = next.body.next_cursor;
    }
    expect(ids.size).toBe(5);
    expect((await call('GET', `${base}/${link}/runs?limit=0`, w.roles.viewer)).status).toBe(400);
  });

  test('conflicts: list open ones, resolve through the engine, only in the own project', async () => {
    const { w, link } = await linked();
    const card = (
      await call('POST', `/api/projects/${w.project.slug}/cards`, O(), {
        title: 'Konfliktkarte',
        column_id: app.ctx.repos.columns.listByProject(w.project.id)[0]!.id,
      })
    ).body.card;
    const item = app.ctx.repos.syncItems.create({
      link_id: link,
      external_id: 'ext-1',
      card_id: card.id,
      base_hashes: {},
      last_synced_at: new Date().toISOString(),
    });
    const { row } = app.ctx.repos.syncConflicts.open({
      link_id: link,
      item_id: item.id,
      field: 'title',
      local_hash: 'a'.repeat(8),
      external_hash: 'b'.repeat(8),
    });
    const base = `/api/projects/${w.project.slug}`;
    const listed = await call('GET', `${base}/sync-conflicts`, w.roles.lead);
    expect(listed.body.conflicts).toEqual([
      expect.objectContaining({
        id: row.id,
        field: 'title',
        external_id: 'ext-1',
        card_id: card.id,
        state: 'open',
      }),
    ]);
    // No values in the answer, only identifiers and the field name.
    expect(listed.text).not.toContain('Konfliktkarte');
    expect(
      (await call('GET', `/api/projects/${w.other.slug}/sync-conflicts`, O())).body.conflicts,
    ).toEqual([]);
    // A conflict of another project cannot be resolved through this one.
    // Both values: lead and owner only, own project only, unknown conflict is 404.
    const values = await call('GET', `${base}/sync-conflicts/${row.id}/values`, w.roles.lead);
    expect(values.status, values.text).toBe(200);
    expect(values.body.values).toEqual({
      field: 'title',
      local: 'unser Wert',
      external: 'externer Wert',
      external_error: null,
    });
    expect(
      (await call('GET', `${base}/sync-conflicts/${row.id}/values`, w.roles.developer)).status,
    ).toBe(403);
    expect(
      (await call('GET', `/api/projects/${w.other.slug}/sync-conflicts/${row.id}/values`, O())).body
        .error.code,
    ).toBe('sync.conflict_not_found');
    expect(
      (await call('GET', `${base}/sync-conflicts/unknown/values`, w.roles.lead)).body.error.code,
    ).toBe('sync.conflict_not_found');
    expect(
      (
        await call('POST', `/api/projects/${w.other.slug}/sync-conflicts/${row.id}/resolve`, O(), {
          choice: 'local',
        })
      ).body.error.code,
    ).toBe('sync.conflict_not_found');
    expect(
      (
        await call('POST', `${base}/sync-conflicts/${row.id}/resolve`, w.roles.lead, {
          choice: 'both',
        })
      ).status,
    ).toBe(400);
    const resolved = await call('POST', `${base}/sync-conflicts/${row.id}/resolve`, w.roles.lead, {
      choice: 'external',
    });
    expect(resolved.status, resolved.text).toBe(200);
    expect(resolved.body.conflict.state).toBe('resolved');
    expect(calls.some((c) => c === `resolve:${row.id}:external:user`)).toBe(true);
    const audit = auditOf('sync.conflict_resolved').at(-1)!;
    expect(audit.details).toEqual({
      project_id: w.project.id,
      link_id: link,
      field: 'title',
      choice: 'external',
    });
    const again = await call('POST', `${base}/sync-conflicts/${row.id}/resolve`, w.roles.lead, {
      choice: 'local',
    });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('sync.conflict_resolved');
    expect((await call('GET', `${base}/sync-conflicts`, w.roles.lead)).body.conflicts).toEqual([]);
    expect(
      (
        await call('POST', `${base}/sync-conflicts/unknown/resolve`, w.roles.lead, {
          choice: 'local',
        })
      ).body.error.code,
    ).toBe('sync.conflict_not_found');
  });

  test('hint numbers of a project come from the database alone', async () => {
    const { w, link } = await linked();
    const base = `/api/projects/${w.project.slug}`;
    const column_id = app.ctx.repos.columns.listByProject(w.project.id)[0]!.id;
    const card = (await call('POST', `${base}/cards`, O(), { title: 'Zahl', column_id })).body.card;
    const item = app.ctx.repos.syncItems.upsert({
      link_id: link,
      external_id: 'x1',
      card_id: card.id,
      base_hashes: { 'u:status': 'unknown_status:h', 'u:title': 'rejected:h' },
      now: new Date().toISOString(),
    }).row;
    app.ctx.repos.syncConflicts.open({
      link_id: link,
      item_id: item.id,
      field: 'text',
      local_hash: 'a',
      external_hash: 'b',
    });
    // The same field from the outbox is not counted twice.
    const { row } = app.ctx.repos.syncOutbox.put({
      link_id: link,
      item_id: item.id,
      op: 'update',
      targets: ['title', 'labels'],
      idempotency_key: 'k',
    });
    app.ctx.repos.syncOutbox.update(row.id, { state: 'rejected' });
    const before = calls.length;
    const reply = await call('GET', `${base}/sync-hints`, w.roles.lead);
    expect(reply.status, reply.text).toBe(200);
    expect(reply.body).toEqual({ cards: [{ card_id: card.id, hints: 1, unsent: 3 }] });
    expect(calls).toHaveLength(before);
    const other = await call('GET', `/api/projects/${w.other.slug}/sync-hints`, O());
    expect(other.body).toEqual({ cards: [] });
  });

  test('hints of a card: lead and owner, own project only, bounded input, audited', async () => {
    const { w } = await linked();
    const card = (
      await call('POST', `/api/projects/${w.project.slug}/cards`, O(), {
        title: 'Hinweiskarte',
        column_id: app.ctx.repos.columns.listByProject(w.project.id)[0]!.id,
      })
    ).body.card;
    const url = `/api/projects/${w.project.slug}/sync-hints/${card.id}`;
    const shown = await call('GET', url, w.roles.lead);
    expect(shown.status, shown.text).toBe(200);
    expect(shown.body).toEqual({ hints: [], unsent: [], source: null });
    const foreign = `/api/projects/${w.other.slug}/sync-hints/${card.id}`;
    const hint = { id: '01JF0000000000000000000001', seen: 'stamp' };
    const body = { choice: 'local', hints: [hint] };
    expect((await call('GET', foreign, O())).status).toBe(404);
    expect((await call('POST', `${foreign}/resolve`, O(), body)).status).toBe(404);
    for (const bad of [
      { choice: 'both', hints: [hint] },
      { choice: 'local', hints: [] },
      { choice: 'local', hints: Array.from({ length: 101 }, () => hint) },
      { choice: 'local', hints: [{ id: hint.id }] },
      { choice: 'local', conflict_ids: [hint.id] },
      { ...body, extra: 1 },
    ]) {
      expect((await call('POST', `${url}/resolve`, w.roles.lead, bad)).status).toBe(400);
    }
    const resolved = await call('POST', `${url}/resolve`, w.roles.lead, body);
    expect(resolved.status, resolved.text).toBe(200);
    expect(resolved.body).toEqual({ resolved: 1 });
    expect(calls).toContain(`hints-resolve:${card.id}:1:local:user`);
    expect(auditOf('sync.hints_resolved').at(-1)!.details).toEqual({
      project_id: w.project.id,
      choice: 'local',
      count: 1,
    });
    const secret = randomToken('rl_');
    app.ctx.repos.apiTokens.create({
      name: 'expired',
      scopes: ['api:write'],
      project_id: null,
      expires_at: new Date(Date.now() - 1000).toISOString(),
      hash: hashToken(secret),
    });
    const expired = { headers: { authorization: 'Bearer ' + secret } };
    expect((await call('GET', url, expired)).status).toBe(401);
    expect((await call('POST', `${url}/resolve`, expired, body)).status).toBe(401);
  });

  test('engine errors pass through with their code', async () => {
    const { w, base, link } = await linked();
    const original = app.ctx.sync!.engine.runNow;
    app.ctx.sync!.engine.runNow = async () => {
      throw new AppError(429, 'sync.rate_limited', 'Zu viele Läufe.');
    };
    try {
      const reply = await call('POST', `${base}/${link}/run`, w.roles.lead, {});
      expect(reply.status).toBe(429);
      expect(reply.body.error.code).toBe('sync.rate_limited');
    } finally {
      app.ctx.sync!.engine.runNow = original;
    }
  });
});

describe('versioned paths and the project lifecycle', () => {
  test('project routes work under /api/v1 and an old path carries the deprecation header', async () => {
    const w = await world();
    const v1 = await app.inject({
      url: `/api/v1/projects/${w.project.slug}/sync-links`,
      cookies: w.roles.viewer.cookies,
    });
    expect(v1.statusCode).toBe(200);
    expect(v1.headers['deprecation']).toBeUndefined();
    const old = await app.inject({
      url: `/api/projects/${w.project.slug}/sync-links`,
      cookies: w.roles.viewer.cookies,
    });
    expect(old.headers['deprecation']).toBe('true');
  });

  test('deleting a project removes its links, and a source delete keeps the cards', async () => {
    const w = await world();
    const source = await makeSource();
    const board = makeBoard(source.id);
    await call('POST', `/api/projects/${w.project.slug}/sync-links`, O(), { board_id: board.id });
    const card = (
      await call('POST', `/api/projects/${w.project.slug}/cards`, O(), {
        title: 'Bleibt',
        column_id: app.ctx.repos.columns.listByProject(w.project.id)[0]!.id,
      })
    ).body.card;
    expect((await call('DELETE', `/api/sync/sources/${source.id}`, O())).status).toBe(204);
    expect(app.ctx.repos.cards.get(card.id)).toBeDefined();
    expect(app.ctx.repos.syncLinks.listByProject(w.project.id)).toHaveLength(0);
  });
});
