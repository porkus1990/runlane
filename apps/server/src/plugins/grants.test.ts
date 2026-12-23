/** Plugin tools that use a connection need the owner's release in a shared project. */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { SESSION_COOKIE } from '../auth/session.ts';
import { hashToken } from '../auth/tokens.ts';
import { createTestApp, loginOwner } from '../testing/app.ts';
import { pluginRuntime, toolStillGranted } from './runtime.ts';

const template = fileURLToPath(new URL('../../../../plugins/_template', import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'runlane-grants-'));
const TOOL = 'demo.template.hello';
let app: FastifyInstance;
let owner: Record<string, string>;
let developer: Record<string, string>;
let connection: string;

beforeAll(async () => {
  app = await createTestApp({ RUNLANE_DATA: join(tmp, 'data') });
  await app.ready();
  owner = await loginOwner(app);
  const dir = join(tmp, 'demo');
  cpSync(template, dir, { recursive: true, filter: (f) => !f.endsWith('node_modules') });
  const file = join(dir, 'runlane.plugin.json');
  const manifest = JSON.parse(readFileSync(file, 'utf8')) as object;
  writeFileSync(
    file,
    JSON.stringify({
      ...manifest,
      id: 'demo',
      sync: undefined,
      permissions: [],
      connections: [{ type: 'demo_api', scopes: [] }],
      mcp: {
        command: 'node',
        args: ['./src/mcp.ts'],
        env: { TOKEN: '${connection.demo_api.secret}' },
      },
    }),
  );
  const origin = { source: 'local-path', location: dir };
  const call = (url: string, payload: object) =>
    app.inject({ method: 'POST', url, cookies: owner, payload });
  const { plugin } = (await call('/api/plugins/preview', origin)).json();
  await call('/api/plugins', origin);
  await call('/api/plugins/demo/enable', {
    digest: plugin.digest,
    permissions: plugin.permissions,
  });
  connection = app.ctx.connections.create(
    { type: 'demo_api', name: 'Demo', secret: 'synthetic-demo-secret', config: {} },
    'system',
  ).id;
  const user = app.ctx.repos.users.create({
    role: 'member',
    email: 'dev@example.org',
    name: 'Dev',
    password_hash: 'unused',
    passkeys: [],
  });
  const token = 'synthetic-grant-developer-session';
  app.ctx.repos.sessions.create({
    user_id: user.id,
    token_hash: hashToken(token),
    expires_at: new Date(Date.now() + 60_000).toISOString(),
  });
  developer = { [SESSION_COOKIE]: token };
});
afterAll(async () => {
  await app.close();
  rmSync(tmp, { recursive: true, force: true });
});

function seed(slug: string, shared: boolean) {
  const { repos } = app.ctx;
  const project = repos.projects.create({ slug, name: slug, sort: `a${slug}` });
  const column = repos.columns.create({
    project_id: project.id,
    name: 'Todo',
    role: 'todo',
    sort: 'a0',
  });
  const card = repos.cards.create({ project_id: project.id, column_id: column.id, title: 'T' });
  if (shared) {
    const user = repos.users.list().find((u) => u.email === 'dev@example.org')!;
    repos.access.members.create({ user_id: user.id, project_id: project.id, role: 'developer' });
  }
  return { project, card, column };
}

const forRun = (cardId: string) =>
  pluginRuntime(app.ctx).forRun({
    runId: 'run',
    cardId,
    tools: [TOOL],
    approvalLevel: 'external',
  });

const setTools = (cardId: string, cookies: Record<string, string>) =>
  app.inject({
    method: 'PATCH',
    url: `/api/cards/${cardId}/agent-config`,
    cookies,
    payload: { tools: [TOOL] },
  });

const grant = (projectId: string, cookies: Record<string, string>, body: object) =>
  app.inject({
    method: 'PUT',
    url: `/api/projects/${projectId}/plugin-grants`,
    cookies,
    payload: body,
  });

test('a project with only the owner keeps working without any release', async () => {
  const { card } = seed('solo', false);
  expect((await setTools(card.id, owner)).statusCode).toBe(200);
  const plugins = forRun(card.id);
  expect(plugins.secretive).toBe(true);
  expect(plugins.config?.tools).toEqual([TOOL]);
});

test('a shared project is closed until the owner releases tool and connection', async () => {
  const { project, card, column } = seed('team', true);
  const refused = await setTools(card.id, developer);
  expect(refused.statusCode).toBe(403);
  expect(refused.json().error.code).toBe('plugins.not_released');
  const created = await app.inject({
    method: 'POST',
    url: `/api/projects/${project.id}/cards`,
    cookies: developer,
    payload: { column_id: column.id, title: 'New', agent_config: { tools: [TOOL] } },
  });
  expect(created.json().error.code).toBe('plugins.not_released');
  // A card that got the tool in another way is refused at assignment.
  const blocked = forRun(card.id);
  expect(blocked.config).toBeNull();
  expect(blocked.skipped.join()).toContain(TOOL);

  // Negative: only the owner releases, not a developer or lead, and not through the project form.
  expect((await grant(project.id, developer, { tools: [TOOL], connections: [] })).statusCode).toBe(
    403,
  );
  await app.inject({
    method: 'PATCH',
    url: `/api/projects/${project.id}`,
    cookies: owner,
    payload: { defaults: { plugin_grant: { tools: [TOOL], connections: [connection] } } },
  });
  expect(app.ctx.repos.projects.get(project.id)!.defaults.plugin_grant).toBeUndefined();

  // Tool without the connection is not enough.
  await grant(project.id, owner, { tools: [TOOL], connections: [] });
  expect(forRun(card.id).config).toBeNull();
  expect((await setTools(card.id, developer)).statusCode).toBe(403);

  await grant(project.id, owner, { tools: [TOOL], connections: [connection] });
  expect((await setTools(card.id, developer)).statusCode).toBe(200);
  const running = forRun(card.id);
  expect(running.config?.tools).toEqual([TOOL]);
  expect(toolStillGranted(running.config!, TOOL)).toBe(true);

  // Withdrawn afterwards: the running gateway and the next run lose the tool.
  await grant(project.id, owner, { tools: [], connections: [] });
  expect(toolStillGranted(running.config!, TOOL)).toBe(false);
  expect(forRun(card.id).config).toBeNull();
});

test('a release of one project does not count for another', async () => {
  const first = seed('one', true);
  const second = seed('two', true);
  await grant(first.project.id, owner, { tools: [TOOL], connections: [connection] });
  expect(forRun(first.card.id).config).not.toBeNull();
  expect(forRun(second.card.id).config).toBeNull();
  expect((await setTools(second.card.id, developer)).statusCode).toBe(403);
});
