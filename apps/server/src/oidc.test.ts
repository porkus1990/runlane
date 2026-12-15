import { generateKeyPairSync, sign, createHash } from 'node:crypto';
import { expect, test } from 'vitest';
import { createTestApp } from './testing/app.ts';
import { SESSION_COOKIE } from './auth/session.ts';

test('OIDC verifies signed ID tokens, PKCE, MFA, state, subject and one-time browser binding', async () => {
  const issuer = 'https://identity.example.org';
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  let nonce = '',
    challenge = '',
    sub = 'owner-1',
    acr = 'strong';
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
      encode({ aud: 'runlane', iss: issuer, iat, exp: iat + 300, nonce, sub, acr });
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
      const cookie = reply.cookies[0]!;
      return {
        url: '/api/auth/oidc/callback?code=example&state=' + params.get('state'),
        cookies: { [cookie.name]: cookie.value },
      };
    };
    const auth = await start();
    const reply = await app.inject(auth);
    expect(reply.statusCode, reply.body).toBe(302);
    expect(reply.cookies.some((c) => c.name === SESSION_COOKIE && c.secure)).toBe(true);
    expect((await app.inject(auth)).statusCode).toBe(401);
    const wrong = await start();
    expect((await app.inject({ ...wrong, url: wrong.url + 'bad' })).statusCode).toBe(401);
    expect(calls).toBe(1);
    acr = 'weak';
    expect((await app.inject(await start())).statusCode).toBe(401);
    acr = 'strong';
    sub = 'not-bound';
    expect((await app.inject(await start())).statusCode).toBe(401);
  } finally {
    await app.close();
  }
});
