import type { FastifyPluginAsync } from 'fastify';
import * as client from 'openid-client';
import { AppError } from '../errors.ts';
import { SESSION_COOKIE, startSession } from '../auth/session.ts';
import { hashToken, randomToken } from '../auth/tokens.ts';

const cookie = '__Host-runlane_oidc';
const route = { config: { public: true, rateLimit: { max: 20, timeWindow: '1 minute' } } };
const oidc: FastifyPluginAsync = async (app) => {
  const ctx = app.ctx;
  const { repos, config } = ctx;
  const policy = config.oidc;
  // Changing identity policy must invalidate password sessions and old provider claims.
  const key = 'auth_policy_digest';
  const digest = hashToken(
    JSON.stringify([
      policy?.issuer,
      policy?.client,
      policy?.owner,
      policy?.required,
      policy?.acr,
      config.sessionHours,
      ...(policy?.maxAgeSeconds !== undefined ? [policy.maxAgeSeconds] : []),
    ]),
  );
  const previous = repos.settings.findByKey(key);
  if (previous?.value !== digest) {
    ctx.db.$client.transaction(() => {
      ctx.db.$client.prepare('DELETE FROM sessions').run();
      repos.settings.setValue(key, digest);
    })();
  }
  if (!policy) return;
  const redirect_uri = config.publicUrl + '/api/auth/oidc/callback';
  const pending = new Map<
    string,
    { state: string; nonce: string; verifier: string; expires: number }
  >();
  let discovered: client.Configuration | undefined;
  async function provider() {
    if (!discovered) {
      const c = await client.discovery(
        new URL(policy!.issuer),
        policy!.client,
        policy!.secret,
        client.ClientSecretBasic(policy!.secret),
        { [client.customFetch]: (url, options) => ctx.fetcher(url, options) },
      );
      client.enableNonRepudiationChecks(c);
      discovered = c;
    }
    return discovered;
  }
  const fail = () =>
    new AppError(401, 'auth.oidc_failed', 'Anmeldung beim Identitätsanbieter fehlgeschlagen.');
  app.get('/api/auth/oidc/start', route, async (_req, reply) => {
    for (const [id, p] of pending) if (p.expires <= Date.now()) pending.delete(id);
    if (pending.size >= 1000) throw fail();
    const id = randomToken(),
      state = client.randomState(),
      nonce = client.randomNonce(),
      verifier = client.randomPKCECodeVerifier();
    try {
      const url = client.buildAuthorizationUrl(await provider(), {
        redirect_uri,
        scope: 'openid',
        response_type: 'code',
        state,
        nonce,
        code_challenge_method: 'S256',
        code_challenge: await client.calculatePKCECodeChallenge(verifier),
        ...(policy.acr ? { acr_values: policy.acr } : {}),
        ...(policy.maxAgeSeconds !== undefined ? { max_age: String(policy.maxAgeSeconds) } : {}),
      });
      pending.set(id, { state, nonce, verifier, expires: Date.now() + 300000 });
      return reply
        .header('Cache-Control', 'no-store')
        .setCookie(cookie, id, {
          path: '/',
          httpOnly: true,
          secure: true,
          sameSite: 'lax',
          maxAge: 300,
        })
        .redirect(url.href);
    } catch {
      throw fail();
    }
  });
  app.get('/api/auth/oidc/callback', route, async (req, reply) => {
    const id = req.cookies[cookie] ?? '';
    const p = pending.get(id);
    pending.delete(id);
    reply.clearCookie(cookie, { path: '/', secure: true }).header('Cache-Control', 'no-store');
    try {
      if (!p || p.expires <= Date.now()) throw fail();
      const url = new URL(redirect_uri);
      url.search = new URL(req.url, config.publicUrl).search;
      const tokens = await client.authorizationCodeGrant(await provider(), url, {
        pkceCodeVerifier: p.verifier,
        expectedNonce: p.nonce,
        expectedState: p.state,
        idTokenExpected: true,
        maxAge: policy.maxAgeSeconds,
      });
      const claims = tokens.claims();
      if (!claims || !claims.sub || (policy.acr && claims.acr !== policy.acr)) throw fail();
      let authenticationExpiresAt: number | undefined;
      if (policy.maxAgeSeconds !== undefined) {
        const now = Date.now();
        const authTime = claims.auth_time;
        if (typeof authTime !== 'number' || authTime * 1000 > now) throw fail();
        authenticationExpiresAt = (authTime + policy.maxAgeSeconds) * 1000;
        if (authenticationExpiresAt <= now) throw fail();
      }
      const identity = repos.access.bySubject(policy.issuer, claims.sub);
      const user =
        claims.sub === policy.owner
          ? repos.users.list().find((u) => u.role === 'owner')
          : identity && !identity.disabled
            ? repos.users.get(identity.user_id)
            : null;
      if (!user || repos.access.identity(user.id)?.disabled) throw fail();
      repos.auditLog.create({ actor: 'user:' + user.id, action: 'auth.oidc' });
      startSession(ctx, reply, user.id, req.cookies[SESSION_COOKIE], authenticationExpiresAt);
      return reply.redirect('/');
    } catch {
      repos.auditLog.create({ actor: 'system', action: 'auth.oidc_failed' });
      throw fail();
    }
  });
};
export default oidc;
