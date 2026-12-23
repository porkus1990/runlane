import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { loginSchema, setupSchema } from '@runlane/shared';
import { actorOf } from '../auth/guard.ts';
import { removeSetupLink } from '../auth/owner.ts';
import { hashPassword, verifyDummy, verifyPassword } from '../auth/password.ts';
import { assertPasswordPolicy, newPasswordInput } from '../auth/password-policy.ts';
import { clearSessionCookies, revokeSessions, startSession } from '../auth/session.ts';
import { hashToken, safeEqual } from '../auth/tokens.ts';
import { AppError, parse } from '../errors.ts';

const changeSchema = z.strictObject({
  current_password: z.string().min(1).max(1024),
  new_password: newPasswordInput,
});
const resetSchema = z.strictObject({
  token: z.string().min(1).max(200),
  new_password: newPasswordInput,
});

const publicRoute = { public: true, rateLimit: { max: 10, timeWindow: '1 minute' } };

const auth: FastifyPluginAsync = async (app) => {
  const { repos } = app.ctx;
  const audit = (actor: string, action: string, details: Record<string, unknown> = {}) =>
    repos.auditLog.create({ actor, action, details });

  app.get('/api/auth/status', { config: { public: true } }, async () => ({
    ...(app.ctx.config.oidc ? { oidc: true, required: app.ctx.config.oidc.required } : {}),
    setup_required: repos.users.count() === 0,
  }));

  app.post('/api/auth/setup', { config: publicRoute }, async (request, reply) => {
    const input = parse(setupSchema, request.body);
    const assertOpen = () => {
      if (repos.users.count() > 0) {
        throw new AppError(409, 'auth.already_set_up', 'Die Einrichtung ist schon abgeschlossen.');
      }
    };
    assertOpen();
    if (!app.ctx.setupToken || !safeEqual(input.token, app.ctx.setupToken)) {
      throw new AppError(403, 'auth.invalid_setup_token', 'Der Einrichtungs-Link ist ungültig.');
    }
    assertPasswordPolicy(input.password, input.email);
    const password_hash = await hashPassword(input.password);
    assertOpen(); // a parallel request may have finished while hashing
    const user = repos.users.create({
      email: input.email.toLowerCase(),
      name: input.name,
      password_hash,
      role: 'owner',
    });
    app.ctx.setupToken = null;
    removeSetupLink(app.ctx, app.log);
    audit(`user:${user.id}`, 'auth.setup');
    if (!app.ctx.config.oidc?.required) startSession(app.ctx, request, reply, user.id);
    return reply.status(201).send({ ok: true });
  });

  app.post('/api/auth/login', { config: { public: true } }, async (request, reply) => {
    if (app.ctx.config.oidc?.required)
      throw new AppError(403, 'auth.forbidden', 'SSO ist erforderlich.');
    const input = parse(loginSchema, request.body);
    const { loginGuard } = app.ctx;
    // Delay applies before any password work, to known and unknown accounts alike.
    loginGuard.assertAllowed(input.email, request.ip);
    const user = repos.users.findByEmail(input.email);
    let valid = false;
    if (user) valid = await verifyPassword(user.password_hash, input.password);
    else await verifyDummy(input.password);
    const identity = user && repos.access.identity(user.id);
    // Accounts bound to the identity provider sign in there. The configured owner keeps the
    // password as a way back in when the provider is optional.
    const external =
      !!identity?.subject &&
      !(user?.role === 'owner' && identity.subject === app.ctx.config.oidc?.owner);
    if (!user || !valid || identity?.disabled || external) {
      loginGuard.recordFailure(input.email, request.ip);
      // Only a short keyed hash, never the typed text (it may be a password).
      audit('system', 'auth.login_failed', { email_hash: loginGuard.emailTag(input.email) });
      throw new AppError(401, 'auth.invalid_credentials', 'E-Mail oder Passwort ist falsch.');
    }
    loginGuard.recordSuccess(input.email);
    audit(`user:${user.id}`, 'auth.login');
    startSession(app.ctx, request, reply, user.id);
    return { ok: true };
  });

  app.post('/api/auth/logout', { config: { sessionOnly: true } }, async (request, reply) => {
    if (request.auth?.kind === 'session') {
      repos.sessions.delete(request.auth.sessionId);
      app.ctx.live.revoke('session', request.auth.sessionId);
    }
    audit(actorOf(request), 'auth.logout');
    clearSessionCookies(app.ctx, reply);
    return { ok: true };
  });

  app.post(
    '/api/auth/password',
    { config: { sessionOnly: true, rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request) => {
      const auth = request.auth;
      if (auth?.kind !== 'session') throw new AppError(401, 'auth.required', 'Bitte anmelden.');
      const input = parse(changeSchema, request.body);
      const user = repos.users.get(auth.user.id);
      if (!user || !(await verifyPassword(user.password_hash, input.current_password))) {
        throw new AppError(
          400,
          'auth.invalid_current_password',
          'Das aktuelle Passwort ist falsch.',
        );
      }
      if (input.new_password === input.current_password) {
        throw new AppError(
          400,
          'auth.password_unchanged',
          'Das neue Passwort muss sich vom aktuellen unterscheiden.',
        );
      }
      assertPasswordPolicy(input.new_password, user.email);
      const password_hash = await hashPassword(input.new_password);
      repos.users.update(user.id, { password_hash, must_change_password: false });
      revokeSessions(app.ctx, user.id, auth.sessionId);
      audit(actorOf(request), 'auth.password_changed');
      return { ok: true };
    },
  );

  // Identical answers for unknown, expired and used links, so the endpoint is no oracle.
  const invalidReset = () =>
    new AppError(400, 'auth.invalid_reset', 'Der Link ist ungültig oder abgelaufen.');
  app.post('/api/auth/reset', { config: publicRoute }, async (request) => {
    const input = parse(resetSchema, request.body);
    const now = new Date().toISOString();
    const link = repos.passwordResets.findByHash(hashToken(input.token));
    if (!link || link.used_at !== null || link.expires_at <= now) throw invalidReset();
    const user = repos.users.get(link.user_id);
    if (!user) throw invalidReset();
    assertPasswordPolicy(input.new_password, user.email);
    const password_hash = await hashPassword(input.new_password);
    const won = app.ctx.db.$client.transaction(() => {
      if (!repos.passwordResets.consume(link.id, now)) return false;
      repos.users.update(user.id, { password_hash, must_change_password: false });
      return true;
    })();
    if (!won) throw invalidReset();
    revokeSessions(app.ctx, user.id);
    audit(`user:${user.id}`, 'auth.password_reset_used');
    return { ok: true };
  });

  app.get('/api/auth/me', { config: { sessionOnly: true } }, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    return { user: request.auth?.kind === 'session' ? request.auth.user : null };
  });
};

export default auth;
