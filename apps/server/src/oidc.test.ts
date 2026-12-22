import { generateKeyPairSync, sign, createHash, randomBytes } from 'node:crypto';
import { openDatabase } from '@werkbank/db';
import { expect, test } from 'vitest';
import { createTestApp, loginOwner, OWNER } from './testing/app.ts';
import { SESSION_COOKIE } from './auth/session.ts';
import { buildApp } from './app.ts';
import { loadConfig } from './config.ts';

test('OIDC verifies signed ID tokens, PKCE, MFA, state, subject and one-time browser binding', async () => {
  const issuer = 'https://identity.example.org';
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  let nonce = '',
    challenge = '',
    sub = 'owner-1';
  let acr: string | undefined = 'strong';
  let authenticationAge: number | undefined = 30;
  let idTokenIssuer = issuer;
  let calls = 0;
  const provider: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path === '/.well-known/openid-configuration')
      return Response.json({
        issuer,
        authorization_endpoint: issuer + '/authorize',
        token_endpoint: issuer + '/token',
        jwks_uri: issuer + '/keys',
        id_token_signing_alg_values_supported: ['RS256'],
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
      });
    if (path === '/keys')
      return Response.json({
        keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k', alg: 'RS256', use: 'sig' }],
      });
    if (path !== '/token') throw new Error('Unexpected request');
    calls++;
    const params = new URLSearchParams(String(init?.body));
    const verifier = params.get('code_verifier')!;
    if (createHash('sha256').update(verifier).digest('base64url') !== challenge)
      return new Response(null, { status: 400 });
    const iat = Math.floor(Date.now() / 1000);
    const payload =
      encode({ alg: 'RS256', kid: 'k' }) +
      '.' +
      encode({
        aud: 'runlane',
        iss: idTokenIssuer,
        iat,
        exp: iat + 300,
        nonce,
        sub,
        acr,
        auth_time: authenticationAge === undefined ? undefined : iat - authenticationAge,
        email: OWNER.email,
        email_verified: true,
      });
    const signature = sign('RSA-SHA256', Buffer.from(payload), privateKey).toString('base64url');
    return Response.json({
      token_type: 'Bearer',
      access_token: 'not-used',
      id_token: payload + '.' + signature,
    });
  };
  const app = await createTestApp(
    {
      WERKBANK_PUBLIC_URL: 'https://run.example.org',
      WERKBANK_OIDC_ISSUER: issuer,
      WERKBANK_OIDC_CLIENT_ID: 'runlane',
      WERKBANK_OIDC_CLIENT_SECRET: 'fixture',
      WERKBANK_OIDC_REQUIRED: '1',
      WERKBANK_OIDC_MFA_ACR: 'strong',
      WERKBANK_OIDC_OWNER_SUB: 'owner-1',
    },
    undefined,
    provider,
  );
  try {
    const start = async () => {
      const reply = await app.inject('/api/auth/oidc/start');
      expect(reply.statusCode).toBe(302);
      const params = new URL(String(reply.headers.location)).searchParams;
      nonce = params.get('nonce')!;
      challenge = params.get('code_challenge')!;
      expect(params.get('code_challenge_method')).toBe('S256');
      expect(params.get('acr_values')).toBe('strong');
      expect(params.get('max_age')).toBe('900');
      const cookie = reply.cookies[0]!;
      return {
        url: '/api/auth/oidc/callback?code=example&state=' + params.get('state'),
        cookies: { [cookie.name]: cookie.value },
      };
    };
    const auth = await start();
    const reply = await app.inject(auth);
    expect(reply.statusCode, reply.body).toBe(302);
    const cookie = reply.cookies.find((c) => c.name === SESSION_COOKIE)!;
    expect(cookie.secure).toBe(true);
    expect(cookie.maxAge).toBeLessThanOrEqual(870);
    expect(
      (await app.inject({ url: '/api/auth/me', cookies: { [SESSION_COOKIE]: cookie.value } }))
        .statusCode,
    ).toBe(200);
    expect((await app.inject(auth)).statusCode).toBe(401);
    const wrong = await start();
    expect((await app.inject({ ...wrong, url: wrong.url + 'bad' })).statusCode).toBe(401);
    expect(calls).toBe(1);
    acr = undefined;
    expect((await app.inject(await start())).statusCode).toBe(401);
    acr = 'weak';
    expect((await app.inject(await start())).statusCode).toBe(401);
    acr = 'strong';
    authenticationAge = undefined;
    expect((await app.inject(await start())).statusCode).toBe(401);
    authenticationAge = 901;
    expect((await app.inject(await start())).statusCode).toBe(401);
    authenticationAge = -60;
    expect((await app.inject(await start())).statusCode).toBe(401);
    authenticationAge = 30;
    idTokenIssuer = 'https://other.example.org';
    expect((await app.inject(await start())).statusCode).toBe(401);
    idTokenIssuer = issuer;
    sub = 'not-bound';
    expect((await app.inject(await start())).statusCode).toBe(401);
  } finally {
    await app.close();
  }
});

test('requiring MFA invalidates legacy password sessions across an app restart', async () => {
  const db = openDatabase(':memory:');
  const env = {
    WERKBANK_OWNER_EMAIL: OWNER.email,
    WERKBANK_OWNER_PASSWORD: OWNER.password,
    WERKBANK_LOG_LEVEL: 'silent',
    WERKBANK_MASTER_KEY: randomBytes(32).toString('base64'),
    WERKBANK_BACKUP: '0',
    WERKBANK_PUBLIC_URL: 'https://run.example.org',
    WERKBANK_OIDC_ISSUER: 'https://identity.example.org',
    WERKBANK_OIDC_CLIENT_ID: 'runlane',
    WERKBANK_OIDC_CLIENT_SECRET: 'fixture',
    WERKBANK_OIDC_OWNER_SUB: 'owner-1',
  };
  try {
    const initial = await buildApp({ db, config: loadConfig(env) });
    const cookies = await loginOwner(initial);
    await initial.close();
    expect(() => loadConfig({ ...env, WERKBANK_OIDC_REQUIRED: '1' })).toThrow(
      /WERKBANK_OIDC_MFA_ACR/,
    );
    const config = loadConfig({
      ...env,
      WERKBANK_OIDC_REQUIRED: '1',
      WERKBANK_OIDC_MFA_ACR: 'strong',
    });
    const secured = await buildApp({ db, config });
    try {
      expect((await secured.inject({ url: '/api/auth/me', cookies })).statusCode).toBe(401);
      expect(secured.ctx.repos.sessions.list()).toHaveLength(0);
    } finally {
      await secured.close();
    }
  } finally {
    db.$client.close();
  }
});
