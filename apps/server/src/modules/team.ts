import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { passwordSchema } from '@runlane/shared';
import { actorOf } from '../auth/guard.ts';
import { hashPassword } from '../auth/password.ts';
import { assertPasswordPolicy } from '../auth/password-policy.ts';
import { idleDeadline, revokeSessions } from '../auth/session.ts';
import { hashToken, randomToken } from '../auth/tokens.ts';
import { AppError, notFound, parse } from '../errors.ts';
import { membersWithoutAccess } from '../team/orphans.ts';
import { activeOwnerCount, exportMember, removeMember } from '../privacy/members.ts';

const owner = { config: { ownerOnly: true } };
const personal = { config: { sessionOnly: true } };
const create = z.strictObject({
  name: z.string().trim().min(1).max(100),
  email: z.email().max(254).toLowerCase(),
  password: passwordSchema.optional(),
  subject: z.string().trim().min(1).max(255).optional(),
});
const membership = z.strictObject({
  role: z.enum(['viewer', 'developer', 'reviewer', 'lead']).nullable(),
});
const migration = z.strictObject({
  project_id: z.string().min(1).max(64),
  role: z.enum(['viewer', 'developer', 'reviewer', 'lead']),
  user_ids: z.array(z.string().min(1).max(64)).max(1000).optional(),
  dry_run: z.boolean().default(false),
});
const removal = z.strictObject({ mode: z.enum(['remove', 'anonymize']).default('remove') });
const RESET_LINK_MINUTES = 60;
type Id = { Params: { id: string } };
const team: FastifyPluginAsync = async (app) => {
  const { ctx } = app;
  const { repos } = ctx;
  const { access, sessions } = repos;
  const revoke = (id: string) => {
    sessions.delete(id);
    ctx.live.revoke('session', id);
  };
  const member = (id: string) => {
    const user = repos.users.get(id);
    if (user?.role !== 'member' || user.deleted_at) throw notFound();
  };
  const invalidate = (id: string) => {
    for (const s of sessions.forUser(id)) revoke(s.id);
  };
  app.get('/api/auth/sessions', personal, async (request) => {
    const auth = request.auth;
    if (auth?.kind !== 'session') throw notFound();
    return {
      sessions: sessions
        .forUser(auth.user.id)
        .filter((s) => Date.parse(s.expires_at) > Date.now())
        .filter((s) => {
          const deadline = idleDeadline(ctx, s);
          return deadline === null || deadline > Date.now();
        })
        .map(({ id, created_at, expires_at, last_used_at, device, ip_prefix }) => ({
          id,
          created_at,
          expires_at,
          last_used_at: last_used_at ?? created_at,
          device,
          ip_prefix,
          current: auth.sessionId === id,
        })),
    };
  });
  // Ends every other session of the own account; the current one stays.
  app.delete('/api/auth/sessions', personal, async (request, reply) => {
    const auth = request.auth;
    if (auth?.kind !== 'session') throw notFound();
    revokeSessions(ctx, auth.user.id, auth.sessionId);
    repos.auditLog.create({ action: 'session.revoked_others', actor: actorOf(request) });
    return reply.status(204).send();
  });
  app.delete<Id>('/api/auth/sessions/:id', personal, async (request, reply) => {
    const auth = request.auth;
    const { id } = request.params;
    if (auth?.kind !== 'session' || sessions.get(id)?.user_id !== auth.user.id) throw notFound();
    revoke(id);
    repos.auditLog.create({ action: 'session.revoked', actor: actorOf(request), target: id });
    return reply.status(204).send();
  });
  app.get('/api/team', owner, async () => ({
    teamProfile: ctx.config.team,
    oidc: !!ctx.config.oidc,
    required: !!ctx.config.oidc?.required,
    without_access: membersWithoutAccess(ctx),
    members: repos.users
      .list()
      .filter((u) => u.role === 'member' && !u.deleted_at)
      .map(({ id, name, email, must_change_password }) => {
        const account = access.identity(id);
        return {
          id,
          name,
          email,
          disabled: !!account?.disabled,
          must_change_password: !!must_change_password,
          subject: account?.subject ?? null,
          projects: access.projects(id).map(({ project_id, role }) => ({ project_id, role })),
        };
      }),
  }));
  // Upgrade from Alpha 1 (HD-4): gives members without any project the same role in one project.
  // Idempotent: someone who already belongs to the project keeps their role.
  app.post('/api/team/migrate-access', owner, async (request) => {
    const body = parse(migration, request.body);
    if (!repos.projects.get(body.project_id)) throw notFound();
    const targets = body.user_ids ? [...new Set(body.user_ids)] : membersWithoutAccess(ctx);
    for (const id of targets) member(id);
    const todo = targets.filter((id) => !access.membership(id, body.project_id));
    if (!body.dry_run && todo.length > 0) {
      ctx.db.$client.transaction(() => {
        for (const id of todo)
          access.members.create({ user_id: id, project_id: body.project_id, role: body.role });
        // Ids and counts only: no name or email ends up in the log.
        repos.auditLog.create({
          actor: actorOf(request),
          action: 'team.access_migrated',
          target: body.project_id,
          details: { role: body.role, count: todo.length, user_ids: todo },
        });
      })();
    }
    return {
      dry_run: body.dry_run,
      assigned: todo.length,
      skipped: targets.length - todo.length,
      remaining: membersWithoutAccess(ctx).length,
    };
  });
  app.post('/api/team', owner, async (request, reply) => {
    const { name, email, password, subject } = parse(create, request.body);
    const policy = ctx.config.oidc;
    if (
      !!password === !!subject ||
      (policy?.required && !subject) ||
      (subject && (!policy || subject === policy.owner))
    )
      throw new AppError(400, 'common.validation', 'Genau eine zulässige Anmeldemethode angeben.');
    if (password) assertPasswordPolicy(password, email);
    const password_hash = await hashPassword(password ?? randomToken());
    const id = ctx.db.$client.transaction(() => {
      if (repos.users.findByEmail(email) || (subject && access.bySubject(policy!.issuer, subject)))
        throw new AppError(409, 'auth.conflict', 'Konto bereits vorhanden.');
      // A password chosen by the owner is temporary: the member must replace it at first login.
      const user = repos.users.create({
        name,
        email,
        password_hash,
        role: 'member',
        must_change_password: !!password,
      });
      access.accounts.create({
        user_id: user.id,
        issuer: subject ? policy!.issuer : null,
        subject: subject ?? null,
      });
      repos.auditLog.create({ actor: actorOf(request), action: 'member.created', target: user.id });
      return user.id;
    })();
    return reply.status(201).send({ id });
  });
  app.patch<Id>('/api/team/:id', owner, async (request, reply) => {
    const { id } = request.params;
    member(id);
    const { disabled } = parse(z.strictObject({ disabled: z.boolean() }), request.body);
    const identity = access.identity(id);
    if (identity) access.accounts.update(identity.id, { disabled });
    else access.accounts.create({ user_id: id, disabled });
    invalidate(id);
    repos.auditLog.create({
      actor: actorOf(request),
      action: disabled ? 'member.disabled' : 'member.enabled',
      target: id,
    });
    return reply.status(204).send();
  });
  // Everything personal about one member (HD-2a), for a data-subject request.
  app.get<Id>('/api/team/:id/export', owner, async (request) => {
    const data = exportMember(ctx, request.params.id);
    if (!data) throw notFound();
    repos.auditLog.create({
      actor: actorOf(request),
      action: 'team.exported',
      target: request.params.id,
    });
    return data;
  });
  // Removes the account (history points to a placeholder) or anonymises it (HD-2a).
  app.delete<Id>('/api/team/:id', owner, async (request, reply) => {
    const { id } = request.params;
    const user = repos.users.get(id);
    if (!user || user.deleted_at) throw notFound();
    const { mode } = parse(removal, request.body);
    if (user.role === 'owner' && activeOwnerCount(ctx) <= 1) {
      throw new AppError(409, 'auth.last_owner', 'Der letzte Besitzer kann nicht entfernt werden.');
    }
    const { sessions: revoked } = await removeMember(ctx, id, mode);
    for (const session of revoked) ctx.live.revoke('session', session);
    // Only the id: no name, email or subject ends up in the log.
    repos.auditLog.create({
      actor: actorOf(request),
      action: 'team.removed',
      target: id,
      details: { mode },
    });
    return reply.status(204).send();
  });
  app.post<Id>(
    '/api/team/:id/reset-link',
    { config: { ownerOnly: true, rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const { id } = request.params;
      member(id);
      if (ctx.config.oidc?.required)
        throw new AppError(400, 'auth.sso_required', 'SSO ist erforderlich.');
      const token = randomToken();
      const expires_at = new Date(Date.now() + RESET_LINK_MINUTES * 60_000).toISOString();
      // A new link replaces older unused ones; expired rows are dropped on the way.
      repos.passwordResets.deleteExpired(new Date().toISOString());
      repos.passwordResets.deleteOpenForUser(id);
      repos.passwordResets.create({ user_id: id, token_hash: hashToken(token), expires_at });
      repos.auditLog.create({
        actor: actorOf(request),
        action: 'auth.password_reset_issued',
        target: id,
      });
      // In the URL fragment, so the token never reaches a request log or a Referer header.
      return reply.status(201).send({
        url: `${ctx.config.publicUrl.replace(/\/$/, '')}/reset#token=${token}`,
        expires_at,
      });
    },
  );
  app.put<{ Params: { id: string; project: string } }>(
    '/api/team/:id/projects/:project',
    owner,
    async (request, reply) => {
      const { id, project } = request.params;
      member(id);
      if (!repos.projects.get(project)) throw notFound();
      const { role } = parse(membership, request.body);
      const before = access.membership(id, project);
      if (before?.role !== role) {
        if (!role && before) access.members.delete(before.id);
        else if (role && before) access.members.update(before.id, { role });
        else if (role) access.members.create({ user_id: id, project_id: project, role });
        if (before) invalidate(id);
        repos.auditLog.create({
          actor: actorOf(request),
          action: 'membership.updated',
          target: id,
          details: { project, role, previous: before?.role ?? null },
        });
      }
      return reply.status(204).send();
    },
  );
};
export default team;
