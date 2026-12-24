import { pluginTokens } from '../plugins/tokens.ts';
/** Google connection and the token handover to a run, against a fake Google. */
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createGateway, type GatewayConfig } from '@runlane/mcp-gateway';
import { resolveTokens } from '@runlane/mcp-gateway/token';
import { pluginRuntime } from '../plugins/runtime.ts';
import { reserveExternal } from '../runs/external.ts';
import { createTestApp, loginOwner } from '../testing/app.ts';

let tmp: string;
const CLIENT_SECRET = 'client-secret-value';
const REFRESH = 'refresh-token-value';
const requests: URLSearchParams[] = [];
let grantedScope = '';
let refreshError: string | null = null;
let accessCount = 0;

const fakeGoogle = (async (url: string | URL | Request, init?: RequestInit) => {
  expect(String(url)).toBe('https://oauth2.googleapis.com/token');
  const body = new URLSearchParams(String(init!.body));
  requests.push(body);
  if (body.get('grant_type') === 'refresh_token' && refreshError) {
    return Response.json({ error: refreshError }, { status: 400 });
  }
  accessCount++;
  return Response.json({
    access_token: `ya29.fake-access-token-number-${accessCount}`,
    expires_in: 3599,
    token_type: 'Bearer',
    ...(body.get('grant_type') === 'authorization_code'
      ? { refresh_token: REFRESH, scope: grantedScope }
      : {}),
  });
}) as typeof fetch;

let app: FastifyInstance;
let cookies: Record<string, string>;
let port: number;
let id: string;
let scopes: string[];

const freePort = () =>
  new Promise<number>((resolve) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });

const call = (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) =>
  app.inject({ method, url, cookies, ...(payload ? { payload } : {}) });

// A fresh server per test: each one sets up exactly the state it needs with the helpers below.
beforeEach(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'runlane-google-'));
  requests.length = 0;
  refreshError = null;
  port = await freePort();
  app = await createTestApp(
    { RUNLANE_DATA: join(tmp, 'data'), RUNLANE_PORT: String(port) },
    undefined,
    fakeGoogle,
  );
  await app.listen({ port, host: '127.0.0.1' });
  cookies = await loginOwner(app);
});
afterEach(async () => {
  await app.close();
  rmSync(tmp, { recursive: true, force: true });
});

async function createConnection() {
  const created = await call('POST', '/api/connections', {
    type: 'google',
    name: 'Google',
    secret: CLIENT_SECRET,
    config: { client_id: ' client-1 ', extra: 'x' },
  });
  id = created.json().connection.id;
  return created;
}

async function installGmail() {
  const origin = { source: 'builtin', location: 'gmail' };
  const { plugin } = (await call('POST', '/api/plugins/preview', origin)).json();
  await call('POST', '/api/plugins', origin);
  const enabled = await call('POST', '/api/plugins/gmail/enable', {
    digest: plugin.digest,
    permissions: plugin.permissions,
  });
  expect(enabled.json().plugin).toMatchObject({ enabled: true, problem: null });
  scopes = (await call('GET', '/api/google')).json().scopes;
  grantedScope = scopes.join(' ');
}

/** A connection with the Gmail plugin, not yet authorized. */
async function prepare() {
  await createConnection();
  await installGmail();
}

/** The same, after a successful consent. */
async function connect() {
  await prepare();
  const state = (await authorize()).searchParams.get('state')!;
  const done = await call('GET', `/api/google/callback?state=${state}&code=the-code`);
  expect(done.headers.location).toBe('/settings?google=ok');
}

function createRun() {
  const project = app.ctx.repos.projects.list()[0]!;
  const column = app.ctx.repos.columns.listByProject(project.id)[0]!;
  const card = app.ctx.repos.cards.create({
    project_id: project.id,
    column_id: column.id,
    number: Math.floor(Math.random() * 1e9),
    title: randomUUID(),
  } as never);
  return app.ctx.repos.runs.create({
    card_id: card.id,
    attempt: 1,
    status: 'claimed',
    executor: 'fake',
    prompt: '',
  } as never);
}

const forRun = (runId: string) =>
  pluginRuntime(app.ctx).forRun({
    runId,
    cardId: null,
    tools: ['gmail.search', 'gmail.send'],
    approvalLevel: 'external',
  });

const gmailEnv = (config: GatewayConfig) =>
  (config.plugins[0]!.server as { env: Record<string, string> }).env;

const authorize = async () => {
  const response = await call('POST', `/api/connections/${id}/google/authorize`);
  return new URL(response.json().url);
};

describe('connecting', () => {
  test('needs a plugin that asks for Google', async () => {
    const created = await createConnection();
    expect(created.json().connection).toMatchObject({
      config: { client_id: 'client-1' },
      secret_hint: null,
    });
    const response = await call('POST', `/api/connections/${id}/google/authorize`);
    expect(response.json().error.code).toBe('google.no_scopes');

    await installGmail();
    const setup = (await call('GET', '/api/google')).json();
    expect(setup.redirect_uri).toBe(`http://localhost:${port}/api/google/callback`);
    expect(scopes).toHaveLength(3);
  });

  test('code flow with state and PKCE; the refresh token is stored encrypted', async () => {
    await prepare();
    const url = await authorize();
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: 'client-1',
      response_type: 'code',
      access_type: 'offline',
      prompt: 'consent',
      code_challenge_method: 'S256',
      scope: grantedScope,
    });
    const state = url.searchParams.get('state')!;

    const forged = await call('GET', '/api/google/callback?state=other&code=c');
    expect(forged.headers.location).toBe('/settings?google=expired');
    expect(requests).toHaveLength(0);

    const done = await call('GET', `/api/google/callback?state=${state}&code=the-code`);
    expect(done.headers.location).toBe('/settings?google=ok');
    const sent = requests.at(-1)!;
    expect(sent.get('code')).toBe('the-code');
    expect(createHash('sha256').update(sent.get('code_verifier')!).digest('base64url')).toBe(
      url.searchParams.get('code_challenge'),
    );

    const replay = await call('GET', `/api/google/callback?state=${state}&code=the-code`);
    expect(replay.headers.location).toBe('/settings?google=expired');

    const list = await call('GET', '/api/connections');
    expect(list.json().connections[0]).toMatchObject({ status: 'ok', scopes });
    for (const secret of [CLIENT_SECRET, REFRESH]) {
      expect(list.body).not.toContain(secret);
      expect(app.ctx.redactor.redact(secret)).toBe('[redacted]');
    }
  });

  test('a cancelled consent changes nothing', async () => {
    await prepare();
    const state = (await authorize()).searchParams.get('state')!;
    const response = await call('GET', `/api/google/callback?state=${state}&error=access_denied`);
    expect(response.headers.location).toBe('/settings?google=denied');
  });

  test('the check refreshes; a revoked grant is reported and keeps the scopes', async () => {
    await connect();
    const ok = await call('POST', `/api/connections/${id}/check`);
    expect(ok.json().result.code).toBe('ok');
    refreshError = 'invalid_grant';
    const bad = await call('POST', `/api/connections/${id}/check`);
    expect(bad.json()).toMatchObject({
      result: { code: 'invalid_token' },
      connection: { status: 'error', scopes },
    });
    refreshError = null;
    await call('POST', `/api/connections/${id}/check`);
  });
});

describe('tokens of a run', () => {
  beforeEach(async () => {
    await connect();
    await call('POST', '/api/projects', { slug: 'demo', name: 'Demo' });
  });

  test('the config holds a one-time ticket, never a token or secret', async () => {
    const run = createRun();
    const before = accessCount;
    const { config, secretive, skipped } = forRun(run.id);
    expect(skipped).toEqual([]);
    // A run that gets a Google token must not get a shell (AP 6.7a).
    expect(secretive).toBe(true);
    expect(accessCount).toBe(before);
    for (const secret of [CLIENT_SECRET, REFRESH, 'ya29.']) {
      expect(JSON.stringify(config)).not.toContain(secret);
    }
    const env = gmailEnv(config!);
    expect(env['GOOGLE_TOKEN']).toMatch(/^werkbank-token:/);

    const resolved = await resolveTokens(env, { renew: true });
    expect(resolved['GOOGLE_TOKEN']).toBe(`ya29.fake-access-token-number-${accessCount}`);
    // The ticket in the config is spent now.
    await expect(resolveTokens(env, { renew: true })).rejects.toThrow('403');

    const renew = JSON.parse(Buffer.from(resolved['GOOGLE_TOKEN_RENEW']!, 'base64url').toString());
    const again = () =>
      app.inject({ method: 'POST', url: '/api/plugin-token', payload: { ticket: renew.ticket } });
    expect((await again()).statusCode).toBe(200);
    expect((await again()).statusCode).toBe(200);
    app.ctx.repos.runs.update(run.id, { status: 'succeeded' });
    expect((await again()).statusCode).toBe(403);
  });

  test('the gateway redeems the ticket and starts the Gmail server', async () => {
    const gateway = await createGateway({ config: forRun(createRun().id).config! });
    const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'agent', version: '1' });
    await gateway.server().connect(serverSide);
    await client.connect(clientSide);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual(['gmail_search', 'gmail_send']);
    } finally {
      await client.close();
      await gateway.close();
    }
  });

  test('the run config releases only the requested Gmail tools and protects send', () => {
    const config = forRun(createRun().id).config!;
    expect(config.tools).toEqual(['gmail.search', 'gmail.send']);
    expect(config.plugins[0]?.tools['gmail.send']).toMatchObject({
      effect: 'external',
      approval_preview: 'email',
      approval_required: true,
    });
  });

  test('dedicated document access cannot be delegated through an ordinary plugin ticket', async () => {
    const run = createRun();
    const ticket = pluginTokens(app.ctx).issue(run.id, id);
    app.ctx.repos.connections.update(id, {
      scopes: [...scopes, 'https://www.googleapis.com/auth/drive.readonly'],
    });
    expect(forRun(run.id).config).toBeNull();
    expect(await pluginTokens(app.ctx).redeem(ticket)).toBeNull();
  });

  test('Gmail exposes only tools with their own granted scopes', () => {
    app.ctx.repos.connections.update(id, {
      scopes: ['https://www.googleapis.com/auth/gmail.readonly'],
    });
    const { config, skipped } = forRun(createRun().id);
    expect(config?.tools).toEqual(['gmail.search']);
    expect(skipped).toEqual([expect.stringContaining('gmail.send')]);
  });

  test('Drive-only grants expose no Gmail tools', () => {
    app.ctx.repos.connections.update(id, {
      scopes: ['https://www.googleapis.com/auth/drive.readonly'],
    });
    const { config, skipped } = forRun(createRun().id);
    expect(config).toBeNull();
    expect(skipped[0]).toContain('Google');
  });

  test('disabling Gmail cancels outstanding Gmail tickets and preserves Calendar', async () => {
    const calendarScope = 'https://www.googleapis.com/auth/calendar.events';
    app.ctx.repos.connections.update(id, { scopes: [...scopes, calendarScope] });
    const origin = { source: 'builtin', location: 'google-calendar' };
    const { plugin } = (await call('POST', '/api/plugins/preview', origin)).json();
    await call('POST', '/api/plugins', origin);
    const enabled = await call('POST', '/api/plugins/google-calendar/enable', {
      digest: plugin.digest,
      permissions: plugin.permissions,
    });
    expect(enabled.json().plugin.enabled).toBe(true);
    const run = createRun();
    const gmail = gmailEnv(forRun(run.id).config!);
    expect((await call('POST', '/api/plugins/gmail/disable')).statusCode).toBe(200);
    await expect(resolveTokens(gmail, { renew: true })).rejects.toThrow('403');
    const calendar = pluginRuntime(app.ctx).forRun({
      runId: run.id,
      cardId: null,
      tools: ['gmail.search', 'google-calendar.list_events'],
      approvalLevel: 'external',
    });
    expect(calendar.config?.plugins.map((plugin) => plugin.id)).toEqual(['google-calendar']);
    expect(app.ctx.connections.get(id).scopes).toContain(calendarScope);
  });

  test('an unresolved Gmail write appears in the workspace inbox and blocks repeat sends', async () => {
    const run = createRun();
    reserveExternal(app.ctx, run.id, 'gmail.send', 'first-attempt');
    expect(() => reserveExternal(app.ctx, run.id, 'gmail.send', 'changed-input')).toThrow();
    app.ctx.repos.runs.update(run.id, { status: 'succeeded' });
    const item = (await call('GET', '/api/workspace?view=overview'))
      .json()
      .rows.find((row: unknown[]) => row[0] === run.card_id);
    expect(item?.[6]).toMatchObject({ gmailPending: true });
    const detail = (await call('GET', '/api/cards/' + run.card_id)).json();
    const operationId = detail.external_pending[0].id;
    expect(
      (
        await call('POST', '/api/cards/' + run.card_id + '/resolve-external', {
          operation_id: operationId,
          performed: false,
          reason: 'Unconfirmed delivery',
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await call('POST', '/api/cards/' + run.card_id + '/resolve-external', {
          operation_id: operationId,
          performed: true,
          reason: 'Verified receipt fixture',
        })
      ).statusCode,
    ).toBe(204);
    expect(
      (await call('GET', '/api/workspace?view=overview'))
        .json()
        .rows.some((row: unknown[]) => row[0] === run.card_id),
    ).toBe(false);
  });
});
