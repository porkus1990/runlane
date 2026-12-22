import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RUNNER_PROTOCOL_VERSION, RUNNER_VERSION } from '@werkbank/runner-core/version';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { SESSION_COOKIE } from '../auth/session.ts';
import { hashToken } from '../auth/tokens.ts';
import { createTestApp, loginOwner } from '../testing/app.ts';

let app: FastifyInstance;
let owner: Record<string, string>;
let project: string;
let another: string;
let logs: string[];
let temporary: string;

beforeEach(async () => {
  logs = [];
  temporary = mkdtempSync(join(tmpdir(), 'runner-pairing-'));
  app = await createTestApp(
    { WERKBANK_RUNNER_DIST: join(temporary, 'runner.mjs') },
    { write: (line) => logs.push(line) },
  );
  owner = await loginOwner(app);
  const projectId = async (slug: string) => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/projects',
      cookies: owner,
      payload: { name: slug, slug },
    });
    expect(response.statusCode).toBe(201);
    return response.json().project.id as string;
  };
  project = await projectId('alpha');
  another = await projectId('beta');
});

afterEach(async () => {
  await app.close();
  rmSync(temporary, { recursive: true, force: true });
});

const call = (action: string, payload: Record<string, unknown>, cookies?: Record<string, string>) =>
  app.inject({ method: 'POST', url: `/api/runners/pairing/${action}`, payload, cookies });

async function begin(version = RUNNER_VERSION) {
  const result = await call('start', {
    name: 'Test Linux',
    version,
    protocol_version: RUNNER_PROTOCOL_VERSION,
  });
  expect(result.statusCode).toBe(201);
  expect(result.headers['cache-control']).toBe('no-store');
  return result.json<{ code: string; device_secret: string; expires_at: string }>();
}

test('requires owner and device, issues once, activates only after the save acknowledgment, and revokes live access', async () => {
  const pairing = await begin();
  expect(Date.parse(pairing.expires_at) - Date.now()).toBeGreaterThan(295_000);
  expect((await call('inspect', { code: pairing.code })).statusCode).toBe(401);
  expect((await call('poll', { device_secret: pairing.device_secret })).statusCode).toBe(202);
  const member = app.ctx.repos.users.create({
    email: 'member@example.org',
    name: 'Member',
    password_hash: 'unused',
    role: 'member',
    passkeys: [],
  });
  app.ctx.repos.sessions.create({
    user_id: member.id,
    token_hash: hashToken('member-cookie'),
    expires_at: pairing.expires_at,
  });
  const approval = { code: pairing.code.toLowerCase(), project_id: project };
  expect((await call('approve', approval, { [SESSION_COOKIE]: 'member-cookie' })).statusCode).toBe(
    403,
  );
  const inspected = await call('inspect', approval, owner);
  expect(inspected.json()).toEqual({
    name: 'Test Linux',
    version: RUNNER_VERSION,
    expires_at: pairing.expires_at,
  });
  expect((await call('approve', approval, owner)).statusCode).toBe(204);
  expect((await call('approve', { ...approval, project_id: another }, owner)).statusCode).toBe(409);
  const impostor = (await begin()).device_secret;
  expect((await call('poll', { device_secret: impostor, code: pairing.code })).statusCode).toBe(
    202,
  );
  const race = await Promise.all([call('poll', pairing), call('poll', pairing)]);
  expect(race.map((response) => response.statusCode).sort()).toEqual([200, 410]);
  const { token } = race.find((response) => response.statusCode === 200)!.json<{ token: string }>();
  const headers = { authorization: `Bearer ${token}` };
  expect((await app.inject({ url: '/api/runners/ws', headers })).statusCode).toBe(401);
  expect((await call('confirm', { device_secret: impostor, token })).statusCode).toBe(410);
  const confirmed = await Promise.all([
    call('confirm', { ...pairing, token }),
    call('confirm', { ...pairing, token }),
  ]);
  expect(confirmed.map(({ statusCode }) => statusCode)).toEqual([200, 200]);
  expect(confirmed[0]!.json()).toEqual(confirmed[1]!.json());
  const [record] = app.ctx.repos.apiTokens.list();
  expect(record).toMatchObject({
    name: 'Test Linux',
    project_id: project,
    scopes: ['runner'],
    hash: hashToken(token),
  });
  expect(record!.expires_at).toBe(confirmed[0]!.json().expires_at);
  expect((await app.inject({ url: `/api/projects/${another}/board`, headers })).statusCode).toBe(
    403,
  );
  let closed = false;
  app.ctx.live.watch({ kind: 'token', token: record! }, app.ctx, () => {
    closed = true;
  });
  expect(
    (await app.inject({ method: 'DELETE', url: '/api/runners/session', headers })).statusCode,
  ).toBe(204);
  expect(closed).toBe(true);
  expect(app.ctx.repos.apiTokens.list()).toEqual([]);
  expect((await app.inject({ url: '/api/runners/ws', headers })).statusCode).toBe(401);
  expect(logs.join('')).not.toContain(pairing.code);
  expect(logs.join('')).not.toContain(token);
  expect(logs.join('')).not.toContain(pairing.device_secret);
});

test('rejects incompatible versions and expired or rejected codes, and discards an undelivered credential', async () => {
  const mismatch = await call('start', {
    name: 'Test',
    version: '0.0.1',
    protocol_version: RUNNER_PROTOCOL_VERSION,
  });
  expect(mismatch.statusCode).toBe(409);
  const rejected = await begin();
  expect((await call('reject', rejected, owner)).statusCode).toBe(204);
  expect((await call('poll', rejected)).statusCode).toBe(410);
  const lost = await begin();
  expect((await call('approve', { code: lost.code, project_id: project }, owner)).statusCode).toBe(
    204,
  );
  expect((await call('poll', lost)).statusCode).toBe(200);
  app.ctx.repos.runnerPairings.update(hashToken(lost.device_secret), {
    expires_at: new Date(0).toISOString(),
  });
  expect((await call('poll', lost)).statusCode).toBe(410);
  expect(app.ctx.repos.apiTokens.list()).toEqual([]);
  expect((await call('inspect', { code: lost.code }, owner)).statusCode).toBe(410);
});

test('rejects nonlocal HTTP and rate limits code requests', async () => {
  const payload = {
    name: 'Test',
    version: RUNNER_VERSION,
    protocol_version: RUNNER_PROTOCOL_VERSION,
  };
  const remote = await app.inject({
    method: 'POST',
    url: '/api/runners/pairing/start',
    payload,
    remoteAddress: '192.0.2.10',
  });
  expect(remote.statusCode).toBe(403);
  for (let count = 0; count < 6; count++) await begin();
  expect((await call('start', payload)).statusCode).toBe(429);
});

test('requires explicit global runner access and serves only the matching standalone download', async () => {
  const create = (input: Record<string, unknown>) =>
    app.inject({
      method: 'POST',
      url: '/api/api-tokens',
      cookies: owner,
      payload: { name: 'Runner', scopes: ['runner'], ...input },
    });
  expect((await create({})).statusCode).toBe(400);
  expect((await create({ allow_global: true })).statusCode).toBe(201);
  expect((await create({ project_id: project })).statusCode).toBe(201);
  expect((await app.inject({ url: '/api/runners/package', cookies: owner })).json()).toEqual({
    available: false,
    url: null,
    version: RUNNER_VERSION,
    setup_url: '/api/runners/setup',
  });
  const marker = `// Runlane Runner ${RUNNER_VERSION}\n`;
  writeFileSync(join(temporary, 'runner.mjs'), marker);
  expect((await app.inject({ url: '/api/runners/download' })).statusCode).toBe(401);
  expect((await app.inject({ url: '/api/runners/package', cookies: owner })).json()).toEqual({
    available: true,
    url: '/api/runners/download',
    version: RUNNER_VERSION,
    setup_url: '/api/runners/setup',
  });
  const download = await app.inject({ url: '/api/runners/download', cookies: owner });
  expect(download.headers['content-disposition']).toContain('werkbank-runner.mjs');
  expect(download.body).toBe(marker);
  expect(
    (await app.inject({ url: '/api/runners/setup', cookies: owner })).headers[
      'content-disposition'
    ],
  ).toContain('runner-account.sh');
});
