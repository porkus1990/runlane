import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { passwordSchema } from '@werkbank/shared';
import { actorOf } from '../auth/guard.ts';
import { hashPassword } from '../auth/password.ts';
import { randomToken } from '../auth/tokens.ts';
import { AppError, notFound, parse } from '../errors.ts';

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
    if (repos.users.get(id)?.role !== 'member') throw notFound();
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
        .map(({ id, created_at, expires_at }) => ({
          id,
          created_at,
          expires_at,
          current: auth.sessionId === id,
        })),
    };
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
    members: repos.users
      .list()
      .filter((u) => u.role === 'member')
      .map(({ id, name, email }) => {
        const account = access.identity(id);
        return {
          id,
          name,
          email,
          disabled: !!account?.disabled,
          subject: account?.subject ?? null,
          projects: access.projects(id).map(({ project_id, role }) => ({ project_id, role })),
        };
      }),
  }));
  app.post('/api/team', owner, async (request, reply) => {
    const { name, email, password, subject } = parse(create, request.body);
    const policy = ctx.config.oidc;
    if (
      !!password === !!subject ||
      (policy?.required && !subject) ||
      (subject && (!policy || subject === policy.owner))
    )
      throw new AppError(400, 'common.validation', 'Genau eine zulässige Anmeldemethode angeben.');
    const password_hash = await hashPassword(password ?? randomToken());
    const id = ctx.db.$client.transaction(() => {
      if (repos.users.findByEmail(email) || (subject && access.bySubject(policy!.issuer, subject)))
        throw new AppError(409, 'auth.conflict', 'Konto bereits vorhanden.');
      const user = repos.users.create({ name, email, password_hash, role: 'member' });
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
