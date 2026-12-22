import type { FastifyPluginAsync } from 'fastify';
import { loginSchema, setupSchema } from '@werkbank/shared';
import { actorOf } from '../auth/guard.ts';
import { hashPassword, verifyDummy, verifyPassword } from '../auth/password.ts';
import { SESSION_COOKIE, startSession } from '../auth/session.ts';
import { safeEqual } from '../auth/tokens.ts';
import { AppError, parse } from '../errors.ts';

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
    const password_hash = await hashPassword(input.password);
    assertOpen(); // a parallel request may have finished while hashing
    const user = repos.users.create({
      email: input.email.toLowerCase(),
      name: input.name,
      password_hash,
      role: 'owner',
    });
    app.ctx.setupToken = null;
    audit(`user:${user.id}`, 'auth.setup');
    if (!app.ctx.config.oidc?.required)
      startSession(app.ctx, reply, user.id, request.cookies[SESSION_COOKIE]);
    return reply.status(201).send({ ok: true });
  });

  app.post('/api/auth/login', { config: publicRoute }, async (request, reply) => {
    if (app.ctx.config.oidc?.required)
      throw new AppError(403, 'auth.forbidden', 'SSO ist erforderlich.');
    const input = parse(loginSchema, request.body);
    const user = repos.users.findByEmail(input.email);
    let valid = false;
    if (user) valid = await verifyPassword(user.password_hash, input.password);
    else await verifyDummy(input.password);
    const identity = user && repos.access.identity(user.id);
    if (!user || !valid || identity?.disabled || identity?.subject) {
      audit('system', 'auth.login_failed', { email: input.email });
      throw new AppError(401, 'auth.invalid_credentials', 'E-Mail oder Passwort ist falsch.');
    }
    audit(`user:${user.id}`, 'auth.login');
    startSession(app.ctx, reply, user.id, request.cookies[SESSION_COOKIE]);
    return { ok: true };
  });

  app.post('/api/auth/logout', { config: { sessionOnly: true } }, async (request, reply) => {
    if (request.auth?.kind === 'session') {
      repos.sessions.delete(request.auth.sessionId);
      app.ctx.live.revoke('session', request.auth.sessionId);
    }
    audit(actorOf(request), 'auth.logout');
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/api/auth/me', { config: { sessionOnly: true } }, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    return { user: request.auth?.kind === 'session' ? request.auth.user : null };
  });
};

export default auth;
