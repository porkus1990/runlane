/** Cards given to people, and push messages per account. Everything is faked. */
import { createECDH, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createRepositories, openDatabase } from '@runlane/db';
import { notifierOf } from '../modules/notifications.ts';
import { createTestApp, loginOwner } from '../testing/app.ts';
import { adoptLegacyDevices } from './prefs.ts';
import type { Lookup } from './safe-url.ts';

let app: FastifyInstance;
let status = 201;
const sent: string[] = [];
const fetcher = (async (url: string | URL | Request) => {
  sent.push(String(url));
  return new Response(null, { status });
}) as typeof fetch;
const lookup: Lookup = async (host) => [
  { address: host.startsWith('internal') ? '10.0.0.1' : '142.250.1.1', family: 4 },
];

const ecdh = createECDH('prime256v1');
ecdh.generateKeys();
const keys = () => ({
  p256dh: ecdh.getPublicKey('base64url'),
  auth: randomBytes(16).toString('base64url'),
});
const endpoint = (name: string) => `https://fcm.googleapis.com/fcm/send/${name}`;
const subscription = (name: string) => ({
  subscription: { endpoint: endpoint(name), keys: keys() },
  label: `${name} phone`,
});

interface Who {
  id: string;
  cookies: Record<string, string>;
}
let owner: Who;
let people: Record<'dora' | 'ben' | 'vera' | 'alien', Who>;
let project: { id: string };
let other: { id: string };

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
const call = (who: Who, method: Method, url: string, payload?: object) =>
  app.inject({ method, url, cookies: who.cookies, ...(payload ? { payload } : {}) });

async function member(name: string, projectId: string, role: string): Promise<Who> {
  const account = { email: `${name}@example.org`, password: `synthetic-${name}-password` };
  const made = await call(owner, 'POST', '/api/team', { ...account, name });
  const id = made.json().id as string;
  await call(owner, 'PUT', `/api/team/${id}/projects/${projectId}`, { role });
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: account });
  const cookie = login.cookies.find((c) => c.value !== '')!;
  const who = { id, cookies: { [cookie.name]: cookie.value } };
  const changed = await call(who, 'POST', '/api/auth/password', {
    current_password: account.password,
    new_password: `${account.password}-neu`,
  });
  expect(changed.statusCode, changed.body).toBeLessThan(300);
  return who;
}

beforeEach(async () => {
  sent.length = 0;
  status = 201;
  app = await createTestApp(
    { RUNLANE_PUBLIC_URL: 'https://runlane.example.org' },
    undefined,
    fetcher,
    lookup,
  );
  const cookies = await loginOwner(app);
  const me = await app.inject({ method: 'GET', url: '/api/auth/me', cookies });
  owner = { id: me.json().user.id, cookies };
  const make = async (slug: string) =>
    (await call(owner, 'POST', '/api/projects', { slug, name: slug })).json().project;
  project = await make('demo');
  other = await make('other');
  people = {
    dora: await member('dora', project.id, 'developer'),
    ben: await member('ben', project.id, 'developer'),
    vera: await member('vera', project.id, 'viewer'),
    alien: await member('alien', other.id, 'developer'),
  };
});
afterEach(() => app.close());

async function device(who: Who, name: string) {
  const added = await call(who, 'POST', '/api/me/notifications/push', subscription(name));
  expect(added.statusCode, added.body).toBe(200);
  return added.json().id as string;
}
async function everyoneWithDevice() {
  await device(owner, 'owner');
  for (const [name, who] of Object.entries(people)) await device(who, name);
}

const column = () => app.ctx.repos.columns.listByProject(project.id)[0]!;
const addCard = (assignee: string | null, who: Who = owner) =>
  call(who, 'POST', `/api/projects/${project.id}/cards`, {
    column_id: column().id,
    title: 'Task',
    assignee,
  });

/** A run of the card, queued by `actor`, that now asks a question. */
async function ask(cardId: string, actor = 'system', parent?: string) {
  const repos = app.ctx.repos;
  const run = repos.runs.create({
    card_id: cardId,
    attempt: repos.runs.listByCard(cardId).length + 1,
    status: 'running',
    executor: 'fake',
    prompt: '',
    ...(parent ? { parent_run_id: parent } : {}),
  } as never);
  repos.cardEvents.create({
    card_id: cardId,
    type: 'run_queued',
    actor,
    payload: { run_id: run.id },
  });
  app.ctx.events.publish({
    type: 'run.updated',
    project_id: project.id,
    data: { run: { ...run, status: 'needs_input' } },
  });
  await notifierOf(app.ctx).idle();
  return run.id;
}

const receivers = () => sent.map((url) => url.split('/').at(-1)!).sort();
const card = async (assignee: string | null) => (await addCard(assignee)).json().card.id as string;
/** Makes the waiting retries due and runs them. */
async function retryNow() {
  sent.length = 0;
  status = 201;
  app.ctx.db.$client
    .prepare("UPDATE notification_deliveries SET next_attempt_at = ? WHERE status = 'pending'")
    .run(new Date(0).toISOString());
  await notifierOf(app.ctx).processDue();
}

describe('people of a project', () => {
  test('ids and names of those with access, never addresses', async () => {
    for (const who of [owner, people.vera]) {
      const response = await call(who, 'GET', `/api/projects/${project.id}/people`);
      const list = response.json().people as { id: string; name: string }[];
      expect(list.map((p) => p.id).sort()).toEqual(
        [owner.id, people.dora.id, people.ben.id, people.vera.id].sort(),
      );
      expect(Object.keys(list[0]!)).toEqual(['id', 'name']);
      expect(response.body).not.toContain('@example.org');
    }
    const foreign = await call(people.alien, 'GET', `/api/projects/${project.id}/people`);
    expect(foreign.statusCode).toBe(403);
    expect((await app.inject(`/api/projects/${project.id}/people`)).statusCode).toBe(401);
  });

  test('a locked account is not offered and cannot be assigned', async () => {
    await call(owner, 'PATCH', `/api/team/${people.ben.id}`, { disabled: true });
    const list = await call(owner, 'GET', `/api/projects/${project.id}/people`);
    expect(list.body).not.toContain(people.ben.id);
    const refused = await addCard(`user:${people.ben.id}`);
    expect(refused.json().error.code).toBe('board.assignee_no_access');
  });

  test('only people with access can be assigned; the former values keep working', async () => {
    for (const assignee of [null, 'agent:default', `user:${owner.id}`, `user:${people.vera.id}`]) {
      expect((await addCard(assignee)).statusCode).toBeLessThan(300);
    }
    for (const assignee of [`user:${people.alien.id}`, 'user:nobody']) {
      const refused = await addCard(assignee);
      expect(refused.statusCode).toBe(400);
      expect(refused.json().error.code).toBe('board.assignee_no_access');
    }
    const id = await card(`user:${people.dora.id}`);
    const patch = (body: object) => call(people.ben, 'PATCH', `/api/cards/${id}`, body);
    expect((await patch({ assignee: `user:${people.alien.id}` })).statusCode).toBe(400);
    // Someone who lost access stays on the card; other changes are still possible.
    await call(owner, 'PUT', `/api/team/${people.dora.id}/projects/${project.id}`, { role: null });
    expect((await patch({ title: 'Renamed' })).statusCode).toBe(200);
    expect((await patch({ assignee: null })).statusCode).toBe(200);
  });
});

describe('recipients', () => {
  beforeEach(everyoneWithDevice);

  test("a question on Dora's card reaches Dora and the owner only", async () => {
    await ask(await card(`user:${people.dora.id}`), `user:${people.ben.id}`);
    expect(receivers()).toEqual(['dora', 'owner']);
  });

  test('without a person the one who started the run hears, also across server follow-ups', async () => {
    const id = await card('agent:default');
    const first = await ask(id, `user:${people.ben.id}`);
    expect(receivers()).toEqual(['ben', 'owner']);
    sent.length = 0;
    await ask(id, 'system', first);
    expect(receivers()).toEqual(['ben', 'owner']);
    sent.length = 0;
    await ask(await card(null));
    expect(receivers()).toEqual(['owner']);
  });

  test('scope and events are chosen per account', async () => {
    const all = { waiting: true, done: true, failed: true };
    await call(people.vera, 'PUT', '/api/me/notifications', { scope: 'all', events: all });
    await call(owner, 'PUT', '/api/me/notifications', { scope: 'off', events: all });
    await call(people.dora, 'PUT', '/api/me/notifications', {
      scope: 'mine',
      events: { ...all, waiting: false },
    });
    await ask(await card(`user:${people.dora.id}`));
    expect(receivers()).toEqual(['vera']);
  });

  test("'all my projects' never includes a project without access", async () => {
    await call(people.alien, 'PUT', '/api/me/notifications', {
      scope: 'all',
      events: { waiting: true, done: true, failed: true },
    });
    await ask(await card(null));
    expect(receivers()).toEqual(['owner']);
  });

  test('operator alerts go to owners only', async () => {
    notifierOf(app.ctx).alert('backup_failed');
    await notifierOf(app.ctx).idle();
    expect(receivers()).toEqual(['owner']);
  });

  const revocations: [string, () => Promise<unknown>][] = [
    [
      'membership removed',
      () =>
        call(owner, 'PUT', `/api/team/${people.dora.id}/projects/${project.id}`, { role: null }),
    ],
    ['locked', () => call(owner, 'PATCH', `/api/team/${people.dora.id}`, { disabled: true })],
    ['removed', () => call(owner, 'DELETE', `/api/team/${people.dora.id}`, { mode: 'remove' })],
    [
      'anonymised',
      () => call(owner, 'DELETE', `/api/team/${people.dora.id}`, { mode: 'anonymize' }),
    ],
    [
      'switched off',
      () =>
        call(people.dora, 'PUT', '/api/me/notifications', {
          scope: 'off',
          events: { waiting: true, done: true, failed: true },
        }),
    ],
  ];
  test.each(revocations)('a waiting message is not sent after: %s', async (_name, revoke) => {
    status = 500;
    await ask(await card(`user:${people.dora.id}`));
    expect(receivers()).toEqual(['dora', 'owner']);
    await revoke();
    await retryNow();
    expect(receivers()).toEqual(['owner']);
    // And nothing new either.
    sent.length = 0;
    await ask(await card(null), `user:${people.dora.id}`);
    expect(receivers()).toEqual(['owner']);
  });

  test('a manual retry of a failed delivery checks access again', async () => {
    status = 400;
    await ask(await card(`user:${people.dora.id}`));
    const rows = app.ctx.db.$client
      .prepare('SELECT id FROM notification_deliveries WHERE user_id = ?')
      .all(people.dora.id) as { id: string }[];
    expect(rows).toHaveLength(1);
    await call(owner, 'PUT', `/api/team/${people.dora.id}/projects/${project.id}`, { role: null });
    sent.length = 0;
    status = 201;
    await call(owner, 'POST', `/api/notifications/deliveries/${rows[0]!.id}/retry`);
    await notifierOf(app.ctx).idle();
    expect(sent).toEqual([]);
    expect(app.ctx.repos.notificationDeliveries.get(rows[0]!.id)).toBeUndefined();
  });
});

describe('own devices', () => {
  test('each account sees and removes only its own', async () => {
    const id = await device(people.dora, 'dora');
    const list = async (who: Who) =>
      (await call(who, 'GET', '/api/me/notifications')).json().push.devices;
    expect(await list(people.dora)).toMatchObject([{ id, label: 'dora phone' }]);
    expect(await list(people.ben)).toEqual([]);
    expect(await list(owner)).toEqual([]);
    const foreign = await call(people.ben, 'DELETE', `/api/me/notifications/push/${id}`);
    expect(foreign.statusCode).toBe(404);
    // The same browser signed in as someone else moves over instead of getting both.
    await device(people.ben, 'dora');
    expect(await list(people.dora)).toEqual([]);
    expect(await list(people.ben)).toHaveLength(1);
  });

  test('defaults, public key and the guards of the routes', async () => {
    const mine = await call(people.dora, 'GET', '/api/me/notifications');
    expect(mine.json()).toMatchObject({ scope: 'mine' });
    expect((await call(owner, 'GET', '/api/me/notifications')).json().scope).toBe('all');
    const key = await call(people.dora, 'POST', '/api/me/notifications/push/key');
    expect(key.json().public_key).toBeTruthy();
    for (const address of [
      'https://internal.example.org/a',
      'https://127.0.0.1/a',
      'http://push.example.org/a',
    ]) {
      const refused = await call(people.dora, 'POST', '/api/me/notifications/push', {
        subscription: { endpoint: address, keys: keys() },
        label: 'x',
      });
      expect(refused.json().error.code).toBe('notifications.invalid_endpoint');
    }
    expect((await app.inject('/api/me/notifications')).statusCode).toBe(401);
    const token = await call(owner, 'POST', '/api/api-tokens', {
      name: 't',
      scopes: ['api:write'],
      confirm_global_write: true,
    });
    const byToken = await app.inject({
      method: 'GET',
      url: '/api/me/notifications',
      headers: { authorization: `Bearer ${token.json().token}` },
    });
    expect(byToken.statusCode).toBeGreaterThanOrEqual(401);
    // The instance settings stay with the owner.
    expect((await call(people.dora, 'GET', '/api/notifications')).statusCode).toBe(403);
    const invalid = await call(people.dora, 'PUT', '/api/me/notifications', {
      scope: 'mine',
      events: { waiting: true, done: true, failed: true },
      user_id: owner.id,
    });
    expect(invalid.statusCode).toBe(400);
  });

  test('export names the devices without their address; removal deletes them', async () => {
    await device(people.dora, 'dora');
    await call(people.dora, 'PUT', '/api/me/notifications', {
      scope: 'all',
      events: { waiting: true, done: false, failed: true },
    });
    const data = await call(owner, 'GET', `/api/team/${people.dora.id}/export`);
    expect(data.json()).toMatchObject({
      push_devices: [{ label: 'dora phone' }],
      notification_preferences: { scope: 'all' },
    });
    expect(data.body).not.toContain('fcm.googleapis.com');
    await call(owner, 'DELETE', `/api/team/${people.dora.id}`, { mode: 'anonymize' });
    expect(app.ctx.repos.pushDevices.listByUser(people.dora.id)).toEqual([]);
    expect(app.ctx.repos.notificationPrefs.findByUser(people.dora.id)).toBeUndefined();
  });
});

describe('devices from before they belonged to accounts', () => {
  const legacy = (name: string) => ({
    endpoint: endpoint(name),
    ...keys(),
    label: `${name} phone`,
    created_at: '2026-01-02T03:04:05.000Z',
  });

  test('move to the owner once, and repeating changes nothing', async () => {
    app.ctx.repos.settings.setValue('push_subscriptions', [legacy('old')]);
    adoptLegacyDevices(app.ctx);
    adoptLegacyDevices(app.ctx);
    app.ctx.repos.settings.setValue('push_subscriptions', [legacy('old')]);
    adoptLegacyDevices(app.ctx);
    expect(app.ctx.repos.pushDevices.listByUser(owner.id)).toMatchObject([
      { label: 'old phone', created_at: '2026-01-02T03:04:05.000Z' },
    ]);
    expect(app.ctx.repos.settings.findByKey('push_subscriptions')).toBeUndefined();
    await ask(await card(null));
    expect(receivers()).toEqual(['old']);
  });

  test('a restart of a filled installation takes them over', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rl-devices-'));
    try {
      const file = join(dir, 'data.db');
      const db = openDatabase(file);
      const repos = createRepositories(db);
      const user = repos.users.create({
        name: 'First',
        email: 'first@example.org',
        password_hash: 'x',
        role: 'owner',
      });
      repos.settings.setValue('push_subscriptions', [legacy('kept')]);
      db.$client.close();
      const second = openDatabase(file);
      const again = createRepositories(second);
      adoptLegacyDevices({ ...app.ctx, db: second, repos: again });
      expect(again.pushDevices.listByUser(user.id)).toHaveLength(1);
      second.$client.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
