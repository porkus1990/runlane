import { generateKeyPairSync, sign } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { createTestApp, loginOwner } from '../testing/app.ts';

const tenant = '11111111-1111-4111-8111-111111111111';
const client = '22222222-2222-4222-8222-222222222222';
const user = '33333333-3333-4333-8333-333333333333';
const other = '44444444-4444-4444-8444-444444444444';
const issuer = `https://login.microsoftonline.com/${tenant}/v2.0`;
const prefix = '/api/graph/connections';
const clientSecret = 'anonymized-client-value';
const accessToken = 'anonymized-short-lived-value';
const refreshToken = 'anonymized-renewal-value';
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'sample', use: 'sig', alg: 'RS256' };

let app: FastifyInstance;
let cookies: Record<string, string>;
let calls: string[];
let nonce: string;
let identity: string;
let tenantClaim: string;
let granted: string[];
let renewed: string;
let tokenFailure: Response | undefined;
let refreshWait: Promise<void> | undefined;
let activeRefresh: (() => void) | undefined;

function idToken() {
  const part = (data: unknown) => Buffer.from(JSON.stringify(data)).toString('base64url');
  const current = Math.floor(Date.now() / 1000);
  const claims = {
    iss: issuer,
    aud: client,
    sub: 'anonymized-pairwise-subject',
    nonce,
    iat: current,
    exp: current + 300,
    tid: tenantClaim,
    oid: user,
  };
  const signed = part({ alg: 'RS256', kid: 'sample' }) + '.' + part(claims);
  return signed + '.' + sign('sha256', Buffer.from(signed), privateKey).toString('base64url');
}

const fetcher: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  calls.push(url.href);
  expect(init?.redirect).toBe('error');
  if (url.pathname === `/${tenant}/discovery/v2.0/keys`) return Response.json({ keys: [jwk] });
  if (url.pathname === `/${tenant}/oauth2/v2.0/token`) {
    const body = new URLSearchParams(String(init?.body));
    expect(body.get('client_secret')).toBe(clientSecret);
    if (tokenFailure) return tokenFailure;
    const code = body.get('grant_type') === 'authorization_code';
    if (code) {
      expect(body.get('code_verifier')).toMatch(/^[a-zA-Z0-9_-]{43}$/);
    } else {
      activeRefresh?.();
      await refreshWait;
    }
    return Response.json({
      token_type: 'Bearer',
      access_token: accessToken,
      refresh_token: code ? refreshToken : renewed,
      scope: ['User.Read', ...granted].join(' '),
      expires_in: 3600,
      ...(code ? { id_token: idToken() } : {}),
    });
  }
  if (url.href === 'https://graph.microsoft.com/v1.0/me?$select=id') {
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer ' + accessToken);
    return Response.json({ id: identity });
  }
  throw new Error('Unexpected mocked provider endpoint');
};

beforeAll(async () => {
  app = await createTestApp({ WERKBANK_GRAPH_ENABLED: '1' }, undefined, fetcher);
  cookies = await loginOwner(app);
}, 60_000);
beforeEach(() => {
  calls = [];
  nonce = '';
  tenantClaim = tenant;
  identity = user;
  granted = [];
  renewed = 'anonymized-rotated-value';
  tokenFailure = undefined;
  refreshWait = undefined;
  activeRefresh = undefined;
});
afterAll(() => app?.close());

async function create(service = 'mail') {
  const response = await app.inject({
    method: 'POST',
    url: prefix,
    cookies,
    payload: {
      name: 'Sample',
      client_secret: clientSecret,
      target: { service, tenant_id: tenant, client_id: client, user_id: user },
    },
  });
  expect(response.statusCode).toBe(201);
  expect(response.body).not.toContain(clientSecret);
  return response.json().connection as {
    id: string;
    config: { owner_id: string; grant_revision: string };
  };
}

async function consentUrl(id: string, capability = 'read') {
  const response = await app.inject({
    method: 'POST',
    url: `${prefix}/${id}/authorize`,
    cookies,
    payload: { capability },
  });
  expect(response.statusCode).toBe(200);
  const url = new URL(response.json().url);
  expect(url.pathname).toBe(`/${tenant}/oauth2/v2.0/authorize`);
  expect(url.searchParams.get('code_challenge_method')).toBe('S256');
  nonce = url.searchParams.get('nonce')!;
  return url;
}

function callback(url: URL, session = cookies) {
  return app.inject({
    method: 'GET',
    cookies: session,
    url: `/api/graph/callback?state=${url.searchParams.get('state')}&code=anonymized-code`,
  });
}

const outcome = (result: string) => `/settings?graph=${result}#settings-microsoft-graph`;
const actor = (row: Awaited<ReturnType<typeof create>>) => ({
  actor: 'user:' + row.config.owner_id,
  purpose: 'graph.test',
});

test('consent is incremental, checks effective rights and rotates credentials without changing grant generation', async () => {
  const mail = await create();
  const read = await consentUrl(mail.id);
  expect(read.searchParams.get('scope')).toContain('Mail.Read');
  expect(read.searchParams.get('scope')).not.toContain('Mail.Send');
  granted = ['Mail.Read', 'Calendars.ReadWrite', 'Mail.Send'];
  expect((await callback(read)).headers.location).toBe(outcome('ok'));
  expect((await callback(read)).headers.location).toBe(outcome('expired'));
  expect(app.ctx.connections.get(mail.id).scopes).toEqual(['Mail.Read']);
  await expect(
    app.ctx.connections.graphAccessToken(mail.id, actor(mail), ['Mail.Send']),
  ).rejects.toMatchObject({ code: 'graph.scope' });

  const write = await consentUrl(mail.id, 'write');
  expect(write.searchParams.get('scope')).toContain('Mail.Read');
  expect(write.searchParams.get('scope')).toContain('Mail.Send');
  expect((await callback(write)).headers.location).toBe(outcome('ok'));
  const config = app.ctx.connections.get(mail.id).config;
  expect(config['grant_revision']).not.toBe(mail.config.grant_revision);
  const ref = app.ctx.repos.connections.get(mail.id)!.secret_ref!;
  const encrypted = app.ctx.repos.secrets.get(ref)!;
  await expect(
    app.ctx.connections.graphAccessToken(mail.id, actor(mail), ['Mail.Send']),
  ).resolves.toBe(accessToken);
  expect(app.ctx.repos.secrets.get(ref)?.iv).not.toBe(encrypted.iv);
  expect(JSON.stringify(app.ctx.repos.secrets.get(ref))).not.toContain(renewed);
  expect(app.ctx.connections.get(mail.id).config).toEqual(config);
  expect(() => app.ctx.connections.getSecret(mail.id, actor(mail))).toThrow();
  expect((await app.inject({ method: 'GET', url: '/api/auth/me', cookies })).statusCode).toBe(200);
});

test('wrong tenant, wrong user, missing consent and another browser session fail closed', async () => {
  const mail = await create();
  granted = ['Mail.Read'];
  const sessionBound = await consentUrl(mail.id);
  expect((await callback(sessionBound, await loginOwner(app))).headers.location).toBe(
    outcome('expired'),
  );
  expect(calls).toEqual([]);
  tenantClaim = other;
  expect((await callback(sessionBound)).headers.location).toBe(outcome('identity'));
  tenantClaim = tenant;
  identity = other;
  expect((await callback(await consentUrl(mail.id))).headers.location).toBe(outcome('identity'));
  identity = user;
  granted = [];
  expect((await callback(await consentUrl(mail.id))).headers.location).toBe(outcome('scope'));
  expect(app.ctx.connections.get(mail.id).scopes).toEqual([]);
});

test('local revocation isolates services and rejects an in-flight refresh', async () => {
  const mail = await create();
  const calendar = await create('calendar');
  granted = ['Mail.Read'];
  expect((await callback(await consentUrl(mail.id))).headers.location).toBe(outcome('ok'));
  granted = ['Calendars.Read'];
  expect((await callback(await consentUrl(calendar.id))).headers.location).toBe(outcome('ok'));
  granted = ['Mail.Read'];
  let release!: () => void;
  refreshWait = new Promise((resolve) => {
    release = resolve;
  });
  const called = new Promise<void>((resolve) => {
    activeRefresh = resolve;
  });
  const token = app.ctx.connections.graphAccessToken(mail.id, actor(mail), ['Mail.Read']);
  await called;
  const revoked = await app.inject({ method: 'POST', url: `${prefix}/${mail.id}/revoke`, cookies });
  expect(revoked.statusCode).toBe(200);
  release();
  await expect(token).rejects.toMatchObject({ code: 'graph.changed' });
  granted = ['Calendars.Read'];
  await expect(
    app.ctx.connections.graphAccessToken(calendar.id, actor(calendar), ['Calendars.Read']),
  ).resolves.toBe(accessToken);
  expect(app.ctx.connections.get(mail.id).scopes).toEqual([]);
});

test('provider throttling preserves grants, and expiration and lost rights invalidate grants', async () => {
  const mail = await create();
  granted = ['Mail.Read'];
  expect((await callback(await consentUrl(mail.id))).headers.location).toBe(outcome('ok'));
  const access = () => app.ctx.connections.graphAccessToken(mail.id, actor(mail), ['Mail.Read']);
  tokenFailure = Response.json({}, { status: 429, headers: { 'Retry-After': '7' } });
  await expect(access()).rejects.toMatchObject({ statusCode: 429, details: { retryAfter: 7 } });
  expect(app.ctx.connections.get(mail.id).scopes).toEqual(['Mail.Read']);
  tokenFailure = undefined;
  granted = [];
  await expect(access()).rejects.toMatchObject({ code: 'graph.scope' });
  expect(app.ctx.connections.get(mail.id).status).toBe('error');
  granted = ['Mail.Read'];
  expect((await callback(await consentUrl(mail.id))).headers.location).toBe(outcome('ok'));
  tokenFailure = Response.json({ error: 'invalid_grant' }, { status: 400 });
  await expect(access()).rejects.toMatchObject({ code: 'graph.expired' });
  expect(app.ctx.connections.get(mail.id).scopes).toEqual([]);
});

test('fresh consent required by Microsoft invalidates the old grant and allows reconnect', async () => {
  const mail = await create();
  granted = ['Mail.Read'];
  expect((await callback(await consentUrl(mail.id))).headers.location).toBe(outcome('ok'));
  const grant = app.ctx.connections.get(mail.id).config['grant_revision'];
  tokenFailure = Response.json({ error: 'consent_required' }, { status: 400 });
  await expect(
    app.ctx.connections.graphAccessToken(mail.id, actor(mail), ['Mail.Read']),
  ).rejects.toMatchObject({ code: 'graph.expired' });
  const invalidated = app.ctx.connections.get(mail.id);
  expect(invalidated.config['grant_revision']).not.toBe(grant);
  expect(invalidated).toMatchObject({ status: 'error', scopes: [] });
  tokenFailure = undefined;
  expect((await callback(await consentUrl(mail.id))).headers.location).toBe(outcome('ok'));
});
test('authentication, generic mutation and non-owner secret use are rejected', async () => {
  const mail = await create();
  expect((await app.inject({ method: 'GET', url: prefix })).statusCode).toBe(401);
  expect(
    (
      await app.inject({
        method: 'PATCH',
        url: '/api/connections/' + mail.id,
        cookies,
        payload: { config: {} },
      })
    ).statusCode,
  ).toBe(403);
  await expect(
    app.ctx.connections.graphAccessToken(mail.id, { actor: 'system', purpose: 'graph.test' }, [
      'Mail.Read',
    ]),
  ).rejects.toMatchObject({ statusCode: 404 });
  expect(calls).toEqual([]);
});
