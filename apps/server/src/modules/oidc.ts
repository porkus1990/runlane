import type { FastifyPluginAsync } from 'fastify';
import * as client from 'openid-client';
import { AppError } from '../errors.ts';
import { startSession } from '../auth/session.ts';
import { hashToken, randomToken } from '../auth/tokens.ts';
import { oidcOwnerBound } from '../auth/oidc-owner.ts';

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
  if (!oidcOwnerBound(ctx)) {
    app.log.warn(
      'RUNLANE_OIDC_OWNER_SUB ist noch keiner bestätigten Anmeldung zugeordnet. Mit dem Besitzerkonto einmal über OIDC anmelden und das Subjekt prüfen (siehe docs/enterprise.md).',
    );
  }
  app.get('/api/auth/oidc/start', route, async (req, reply) => {
    ctx.authPending.purge();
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
        ...(policy.acr.length ? { acr_values: policy.acr.join(' ') } : {}),
        ...(policy.maxAgeSeconds !== undefined ? { max_age: String(policy.maxAgeSeconds) } : {}),
      });
      ctx.authPending.start({
        purpose: 'oidc',
        handle: id,
        ip: req.ip,
        state,
        nonce,
        verifier,
        payload: {},
      });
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
    // Atomic and one-time: a second callback with the same cookie finds nothing.
    const p = id ? ctx.authPending.redeem('oidc', id) : null;
    reply.clearCookie(cookie, { path: '/', secure: true }).header('Cache-Control', 'no-store');
    try {
      if (!p || !p.nonce) throw fail();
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
      if (!claims || !claims.sub) throw fail();
      if (policy.acr.length && !(typeof claims.acr === 'string' && policy.acr.includes(claims.acr)))
        throw fail();
      // `max_age` was requested: the provider must say when the person last signed in, and the
      // session ends with that sign-in.
      let authenticationExpiresAt: number | undefined;
      if (policy.maxAgeSeconds !== undefined) {
        const now = Date.now();
        const authTime = (claims as Record<string, unknown>)['auth_time'];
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
      // First confirmed owner sign-in: remember the subject, so the configuration is known good.
      if (claims.sub === policy.owner && !repos.access.bySubject(policy.issuer, claims.sub)) {
        const own = repos.access.identity(user.id);
        if (own)
          repos.access.accounts.update(own.id, { issuer: policy.issuer, subject: claims.sub });
        else
          repos.access.accounts.create({
            user_id: user.id,
            issuer: policy.issuer,
            subject: claims.sub,
          });
      }
      repos.auditLog.create({ actor: 'user:' + user.id, action: 'auth.oidc' });
      startSession(ctx, req, reply, user.id, authenticationExpiresAt);
      return reply.redirect('/');
    } catch {
      repos.auditLog.create({ actor: 'system', action: 'auth.oidc_failed' });
      throw fail();
    }
  });
};
export default oidc;
