import type { FastifyInstance } from 'fastify';
import { expect, test, vi } from 'vitest';
import { SESSION_COOKIE } from './auth/session.ts';
import { createTestApp, loginOwner, OWNER } from './testing/app.ts';

async function openEventStream(
  app: FastifyInstance,
  options: { cookies?: Record<string, string>; headers?: Record<string, string> },
) {
  const subscribers = app.ctx.events.size;
  const result = app.inject({ url: '/api/events', ...options }).then((response) => response);
  await vi.waitFor(() => expect(app.ctx.events.size).toBe(subscribers + 1));
  return { result };
}

test('login replaces the same browser session and closes its live event stream', async () => {
  const app = await createTestApp();
  try {
    const cookies = await loginOwner(app);
    const otherBrowser = await loginOwner(app);
    const stream = await openEventStream(app, { cookies });
    const renewed = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: OWNER,
      cookies,
    });
    expect(renewed.statusCode).toBe(200);
    expect((await stream.result).body).toBe(': connected\n\n');
    expect((await app.inject({ url: '/api/auth/me', cookies })).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/auth/me', cookies: otherBrowser })).statusCode).toBe(200);
    const token = renewed.cookies.find(({ name }) => name === SESSION_COOKIE)!.value;
    expect(
      (await app.inject({ url: '/api/auth/me', cookies: { [SESSION_COOKIE]: token } })).statusCode,
    ).toBe(200);
  } finally {
    await app.close();
  }
});

test('a session revoked during pre-validation cannot reach a protected action', async () => {
  const app = await createTestApp();
  try {
    let performed = false;
    app.post(
      '/api/identity-fixture',
      {
        preValidation: async (request) => {
          if (request.auth?.kind === 'session')
            app.ctx.repos.sessions.delete(request.auth.sessionId);
        },
      },
      async () => {
        performed = true;
        return { ok: true };
      },
    );
    const cookies = await loginOwner(app);
    const result = await app.inject({ method: 'POST', url: '/api/identity-fixture', cookies });
    expect(result.statusCode).toBe(401);
    expect(performed).toBe(false);
  } finally {
    await app.close();
  }
});

test('rotating a token disconnects old streams and retains the token scope', async () => {
  const app = await createTestApp();
  try {
    const cookies = await loginOwner(app);
    const created = await app.inject({
      method: 'POST',
      url: '/api/api-tokens',
      cookies,
      payload: { name: 'Reader', scopes: ['api:read'] },
    });
    expect(created.statusCode).toBe(201);
    const { token, secret } = created.json();
    const headers = { authorization: 'Bearer ' + secret };
    const stream = await openEventStream(app, { headers });
    const endpoint = '/api/api-tokens/' + token.id + '/rotate';
    expect((await app.inject({ method: 'POST', url: endpoint, headers })).statusCode).toBe(403);
    const rotated = await app.inject({ method: 'POST', url: endpoint, cookies });
    expect(rotated.statusCode).toBe(200);
    expect(rotated.headers['cache-control']).toBe('no-store');
    expect(rotated.json().token).toMatchObject({ id: token.id, scopes: ['api:read'] });
    expect((await stream.result).body).toBe(': connected\n\n');
    expect((await app.inject({ url: '/api/projects', headers })).statusCode).toBe(401);
    const replacement = { authorization: 'Bearer ' + rotated.json().secret };
    expect((await app.inject({ url: '/api/projects', headers: replacement })).statusCode).toBe(200);
    expect(
      (await app.inject({ method: 'POST', url: '/api/projects', headers: replacement })).statusCode,
    ).toBe(403);

    const currentStream = await openEventStream(app, { headers: replacement });
    app.ctx.repos.apiTokens.delete(token.id);
    app.ctx.events.publish({ type: 'card.moved', project_id: null, data: 'must not be delivered' });
    expect((await currentStream.result).body).toBe(': connected\n\n');
  } finally {
    await app.close();
  }
});
