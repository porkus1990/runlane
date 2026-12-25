/** Notifications against a fake push service, fake ntfy and a mail server on loopback. */
import { createECDH, randomBytes, randomUUID } from 'node:crypto';
import { createServer, type AddressInfo, type Server } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createApprovalService } from '../approvals/service.ts';
import { notifierOf } from '../modules/notifications.ts';
import { runService } from '../runs/service.ts';
import { createTestApp, loginOwner } from '../testing/app.ts';
import { isPublicAddress, isPushEndpoint, type Lookup } from './safe-url.ts';

interface Sent {
  url: string;
  headers: Record<string, string>;
  body: Buffer;
  redirect: string | undefined;
}
const sent: Sent[] = [];
let status = 201;

const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
  sent.push({
    url: String(url),
    headers: init!.headers as Record<string, string>,
    body: Buffer.from(init!.body as Uint8Array),
    redirect: init!.redirect,
  });
  return new Response(null, { status });
}) as typeof fetch;

const lookup: Lookup = async (host) => [
  { address: host.startsWith('internal') ? '10.0.0.1' : '142.250.1.1', family: 4 },
];

/** Just enough SMTP to accept a mail. */
const mails: string[] = [];
let smtp: Server;
let smtpPort: number;

let app: FastifyInstance;
let cookies: Record<string, string>;

const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) =>
  app.inject({ method, url, cookies, ...(payload ? { payload } : {}) });

beforeAll(async () => {
  smtp = createServer((socket) => {
    let data = false;
    let mail = '';
    socket.write('220 fake\r\n');
    socket.on('data', (chunk) => {
      const text = chunk.toString();
      if (data) {
        mail += text;
        if (!mail.endsWith('\r\n.\r\n')) return;
        data = false;
        mails.push(mail);
        socket.write('250 ok\r\n');
      } else if (/^EHLO/i.test(text)) socket.write('250-fake\r\n250 AUTH PLAIN\r\n');
      else if (/^AUTH/i.test(text)) socket.write('235 ok\r\n');
      else if (/^DATA/i.test(text)) {
        data = true;
        mail = '';
        socket.write('354 go\r\n');
      } else if (/^QUIT/i.test(text)) socket.end('221 bye\r\n');
      else socket.write('250 ok\r\n');
    });
  });
  await new Promise<void>((resolve) => smtp.listen(0, '127.0.0.1', resolve));
  smtpPort = (smtp.address() as AddressInfo).port;
});
afterAll(() => {
  smtp.close();
});

/** A server with a project and nothing configured, for every test that needs one. */
async function freshApp() {
  sent.length = 0;
  mails.length = 0;
  status = 201;
  app = await createTestApp(
    { RUNLANE_PUBLIC_URL: 'https://runlane.example.org' },
    undefined,
    fetcher,
    lookup,
  );
  cookies = await loginOwner(app);
  await call('POST', '/api/projects', { slug: 'demo', name: 'Demo' });
}

const off = { enabled: false };
const settings = (patch: object = {}) => ({
  events: { waiting: true, done: true, failed: true },
  ntfy: { ...off, url: 'https://ntfy.example.org', topic: '' },
  email: { ...off, host: '', port: 587, security: 'starttls', user: '', from: '', to: '' },
  ...patch,
});
const ntfyOn = { enabled: true, url: 'https://ntfy.example.org', topic: 'runlane-x' };

const ecdh = createECDH('prime256v1');
ecdh.generateKeys();
const subscription = (endpoint: string) => ({
  subscription: {
    endpoint,
    keys: { p256dh: ecdh.getPublicKey('base64url'), auth: randomBytes(16).toString('base64url') },
  },
  label: 'Chrome (Android)',
});

function createRun(title: string) {
  const project = app.ctx.repos.projects.list()[0]!;
  const column = app.ctx.repos.columns.listByProject(project.id)[0]!;
  const card = app.ctx.repos.cards.create({
    project_id: project.id,
    column_id: column.id,
    number: Math.floor(Math.random() * 1e9),
    title,
  } as never);
  return app.ctx.repos.runs.create({
    card_id: card.id,
    attempt: 1,
    status: 'running',
    executor: 'fake',
    prompt: '',
  } as never);
}

const ntfyMessages = () =>
  sent.filter((s) => s.url.startsWith('https://ntfy')).map((s) => JSON.parse(s.body.toString()));

describe('outgoing addresses', () => {
  test.each([
    '10.1.2.3',
    '127.0.0.1',
    '169.254.169.254',
    '192.168.1.1',
    '::1',
    'fd00::1',
    '::ffff:10.0.0.1',
  ])('%s is not public', (address) => expect(isPublicAddress(address)).toBe(false));

  test.each([
    'http://push.example.org/a',
    'https://127.0.0.1/a',
    'https://[::1]/a',
    'https://localhost/a',
    'https://nas.local/a',
    'https://user@push.example.org/a',
    'https://push.example.org:8443/a',
    'https://internal.example.org/a',
  ])('push endpoint %s is refused', async (endpoint) => {
    expect(await isPushEndpoint(endpoint, lookup)).toBe(false);
  });
});

describe('settings', () => {
  beforeEach(freshApp);
  afterEach(() => app.close());

  test('only a browser session may see or change them', async () => {
    const token = await call('POST', '/api/api-tokens', {
      name: 't',
      scopes: ['api:write'],
      confirm_global_write: true,
    });
    const response = await app.inject({
      method: 'PUT',
      url: '/api/notifications',
      headers: { authorization: `Bearer ${token.json().token}` },
      payload: settings(),
    });
    expect(token.statusCode).toBeLessThan(300);
    expect(response.statusCode).toBe(401);
  });

  test('tokens are stored encrypted, never shown and bound to their server', async () => {
    const saved = await call('PUT', '/api/notifications', {
      ...settings({ ntfy: ntfyOn }),
      ntfy_token: 'tk_secretsecretsecret',
    });
    expect(saved.json()).toMatchObject({ has_ntfy_token: true, ntfy: ntfyOn });
    expect(saved.body).not.toContain('tk_secret');
    const moved = await call(
      'PUT',
      '/api/notifications',
      settings({ ntfy: { ...ntfyOn, url: 'https://ntfy.attacker.example' } }),
    );
    expect(moved.json().error.code).toBe('notifications.secret_needed');
    const plain = await call(
      'PUT',
      '/api/notifications',
      settings({ ntfy: { ...ntfyOn, url: 'http://ntfy.example.org' } }),
    );
    expect(plain.json().error.code).toBe('notifications.invalid_url');
    const unencrypted = await call(
      'PUT',
      '/api/notifications',
      settings({ email: { ...settings().email, host: 'mail.example.org', security: 'none' } }),
    );
    expect(unencrypted.statusCode).toBe(400);
  });

  test('devices are checked, listed without endpoint and removable', async () => {
    const refused = await call(
      'POST',
      '/api/notifications/push',
      subscription('https://internal.example.org/x'),
    );
    expect(refused.json().error.code).toBe('notifications.invalid_endpoint');
    const endpoint = 'https://fcm.googleapis.com/fcm/send/abc';
    const added = await call('POST', '/api/notifications/push', subscription(endpoint));
    const state = await call('GET', '/api/notifications');
    expect(state.json().push.devices).toMatchObject([{ id: added.json().id }]);
    expect(state.body).not.toContain(endpoint);
    const key = await call('POST', '/api/notifications/push/key');
    expect(key.json().public_key).toMatch(/^[A-Za-z0-9_-]{80,}$/);
  });
});

describe('sending', () => {
  // Every test starts with one push device and ntfy switched on.
  beforeEach(async () => {
    await freshApp();
    const saved = await call('PUT', '/api/notifications', {
      ...settings({ ntfy: ntfyOn }),
      ntfy_token: 'tk_secretsecretsecret',
    });
    expect(saved.statusCode).toBe(200);
    const endpoint = 'https://fcm.googleapis.com/fcm/send/abc';
    const added = await call('POST', '/api/notifications/push', subscription(endpoint));
    expect(added.statusCode).toBeLessThan(300);
  });
  afterEach(() => app.close());

  test('a test goes over every channel; push is signed and encrypted', async () => {
    await call('PUT', '/api/notifications', {
      ...settings({
        ntfy: ntfyOn,
        email: {
          enabled: true,
          host: '127.0.0.1',
          port: smtpPort,
          security: 'none',
          user: 'me',
          from: 'runlane@example.org',
          to: 'owner@example.org',
        },
      }),
      ntfy_token: 'tk_secretsecretsecret',
      email_password: 'smtp-password-value',
    });
    sent.length = 0;
    const response = await call('POST', '/api/notifications/test');
    expect(response.json().results).toEqual([
      { channel: 'push', ok: true },
      { channel: 'ntfy', ok: true },
      { channel: 'email', ok: true },
    ]);
    const push = sent.find((s) => s.url.includes('fcm'))!;
    expect(push.headers['Content-Encoding']).toBe('aes128gcm');
    expect(push.headers['Authorization']).toMatch(/^vapid t=.+, k=.+/);
    expect(push.body.toString()).not.toContain('Testnachricht');
    const ntfy = sent.find((s) => s.url === 'https://ntfy.example.org')!;
    expect(ntfy.headers['Authorization']).toBe('Bearer tk_secretsecretsecret');
    expect(ntfy.redirect).toBe('error');
    expect(ntfyMessages()[0]).toMatchObject({
      topic: 'runlane-x',
      click: 'https://runlane.example.org/settings',
    });
    expect(mails.at(-1)).toContain('https://runlane.example.org/settings');
  });

  test('the language of the instance decides; an older client keeps the chosen one', async () => {
    const save = (patch: object) =>
      call('PUT', '/api/notifications', { ...settings({ ntfy: ntfyOn }), ...patch });
    expect((await call('GET', '/api/notifications')).json().language).toBe('de');
    expect((await save({ language: 'en' })).json().language).toBe('en');
    expect((await save({})).json().language).toBe('en');
    sent.length = 0;
    await call('POST', '/api/notifications/test');
    expect(ntfyMessages()[0]).toMatchObject({
      title: 'Runlane: Test message',
      message: expect.stringContaining('Notifications work.'),
    });
    sent.length = 0;
    const run = createRun('Card');
    runService(app.ctx).requestApproval(run.id, {
      kind: 'send',
      title: 'gmail.send',
      text: 'x',
      request: { tool: 'gmail.send', hash: randomUUID(), input: {} },
    });
    await notifierOf(app.ctx).idle();
    expect(ntfyMessages()[0].title).toBe('Runlane: Approval needed');
  });

  test('an approval request links to the approval and names only the card', async () => {
    sent.length = 0;
    const run = createRun(`Mail an Max ${'ghp_'}${'a'.repeat(36)}`);
    const approval = runService(app.ctx).requestApproval(run.id, {
      kind: 'send',
      title: 'gmail.send',
      text: 'geheimer Mailtext',
      request: { tool: 'gmail.send', hash: randomUUID(), input: { body: 'geheimer Mailtext' } },
    });
    await notifierOf(app.ctx).idle();
    const [message] = ntfyMessages();
    expect(message.title).toBe('Runlane: Freigabe nötig');
    expect(message.click).toBe(`https://runlane.example.org/approvals/${approval.id}`);
    expect(message.message).toContain('Mail an Max');
    expect(JSON.stringify(message)).not.toMatch(/ghp_a|geheimer|gmail\.send/);
    expect(ntfyMessages()).toHaveLength(1);
    expect(createApprovalService(app.ctx).get(approval.id).status).toBe('pending');
  });

  test('question, done and failed; continuations and switched-off events stay silent', async () => {
    const publish = (patch: object) => {
      const run = createRun('Karte');
      const updated = app.ctx.repos.runs.update(run.id, patch)!;
      app.ctx.events.publish({ type: 'run.updated', project_id: null, data: { run: updated } });
      // The same status again is not a second notification.
      app.ctx.events.publish({ type: 'run.updated', project_id: null, data: { run: updated } });
      return updated;
    };
    const titles = async () => {
      await notifierOf(app.ctx).idle();
      const found = ntfyMessages().map((m) => m.title);
      sent.length = 0;
      return found;
    };
    sent.length = 0;
    publish({ status: 'needs_input' });
    expect(await titles()).toEqual(['Runlane: Rückfrage wartet']);
    publish({ status: 'succeeded' });
    expect(await titles()).toEqual(['Runlane: Lauf fertig']);
    publish({ status: 'failed', exit_reason: 'boom' });
    expect(await titles()).toEqual(['Runlane: Lauf fehlgeschlagen']);
    publish({ status: 'failed', exit_reason: 'not_completed' });
    expect(await titles()).toEqual(['Runlane: Es fehlt noch etwas']);
    publish({ status: 'succeeded', exit_reason: 'answered' });
    publish({ status: 'cancelled' });
    expect(await titles()).toEqual([]);
    publish({ status: 'cancelled', exit_reason: 'parked_expired' });
    expect(await titles()).toEqual(['Runlane: Lauf fehlgeschlagen']);
    await call(
      'PUT',
      '/api/notifications',
      settings({ ntfy: ntfyOn, events: { waiting: true, done: false, failed: true } }),
    );
    publish({ status: 'succeeded' });
    expect(await titles()).toEqual([]);
  });

  test('a subscription the push service dropped is removed; errors name no address', async () => {
    status = 410;
    const response = await call('POST', '/api/notifications/test');
    status = 201;
    expect(response.json().results[0]).toEqual({ channel: 'push', ok: true });
    expect((await call('GET', '/api/notifications')).json().push.devices).toEqual([]);
    status = 500;
    const failed = await call('POST', '/api/notifications/test');
    status = 201;
    expect(failed.json().results).toEqual([
      { channel: 'ntfy', ok: false, error: 'ntfy meldet HTTP 500.', code: 'http_5xx' },
    ]);
  });
});
