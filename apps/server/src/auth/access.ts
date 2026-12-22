import type { FastifyRequest } from 'fastify';
import { findCard, findProject, findColumn } from '../board/common.ts';
import type { AppContext } from '../context.ts';
import { AppError } from '../errors.ts';
import type { Auth } from './guard.ts';

export function restricted(auth: Auth) {
  return auth.kind === 'token' ? auth.token.project_id !== null : auth.user.role !== 'owner';
}

export function projectRole(ctx: AppContext, auth: Auth, project: string) {
  if (auth.kind === 'token')
    return auth.token.project_id === project
      ? auth.token.scopes.includes('api:write')
        ? 'developer'
        : 'viewer'
      : undefined;
  return ctx.repos.access.membership(auth.user.id, project)?.role;
}

export function permissions(ctx: AppContext, auth: Auth | null, project: string) {
  if (!auth || !restricted(auth)) return {};
  const role = projectRole(ctx, auth, project);
  return {
    permissions: {
      edit: role === 'developer' || role === 'lead',
      manage: role === 'lead',
      review: role === 'reviewer' || role === 'lead',
    },
  };
}

export function visible(ctx: AppContext, auth: Auth | null, project: string | null) {
  return !!auth && (!restricted(auth) || (!!project && !!projectRole(ctx, auth, project)));
}

const shared = new Set([
  '/api/flows/reviews',
  '/api/workspace',
  '/api/projects',
  '/api/cards',
  '/api/runs',
  '/api/approvals',
  '/api/events',
]);
const personal = new Set([
  '/api/auth/logout',
  '/api/auth/me',
  '/api/auth/sessions',
  '/api/auth/sessions/:id',
]);
const read = new Set([
  '/api/projects/:id',
  '/api/projects/:id/board',
  '/api/projects/:id/cards',
  '/api/projects/:id/columns',
  '/api/projects/:id/repos',
  '/api/projects/:id/plans',
  '/api/projects/:id/plan-output',
  '/api/projects/:id/knowledge',
  '/api/plans/:id',
  '/api/cards/:id',
  '/api/cards/:id/comments',
  '/api/cards/:id/events',
  '/api/cards/:id/runs',
  '/api/runs/:id',
  '/api/runs/:id/events',
  '/api/runs/:id/stream',
  '/api/approvals/:id',
]);
const develop = new Set([
  'POST /api/projects/:id/cards',
  'POST /api/projects/:id/cost-previews',
  'POST /api/projects/:id/plans',
  'POST /api/projects/:id/plan-output',
  'POST /api/plans/:id/revisions',
  'PATCH /api/cards/:id',
  'PATCH /api/cards/:id/agent-config',
  'POST /api/cards/:id/move',
  'POST /api/cards/:id/runs',
  'POST /api/runs/:id/cancel',
  'POST /api/runs/:id/retry',
  'POST /api/runs/:id/rework',
  'POST /api/runs/:id/input',
]);
const manage = new Set([
  'POST /api/projects/:id/columns',
  'POST /api/projects/:id/knowledge',
  'PUT /api/projects/:id/plan-start-policy',
  'POST /api/plans/:id/approve',
  'POST /api/plans/:id/start',
  'POST /api/plans/:id/dispatch',
  'POST /api/plans/:id/pause',
  'PATCH /api/columns/:id',
  'DELETE /api/columns/:id',
  'POST /api/columns/:id/move',
]);
const review = new Set([
  'POST /api/plans/:id/accept',
  'POST /api/plans/:id/revoke-handoff',
  'POST /api/projects/:id/flow-review',
  'POST /api/approvals/:id/decision',
  'POST /api/approvals/:id/resume',
  'GET /api/cards/:id/pull-request/review',
  'POST /api/cards/:id/pull-request/review',
]);

function projectOf(ctx: AppContext, path: string, id: string) {
  switch (path.split('/')[2]) {
    case 'projects':
      return findProject(ctx, id).id;
    case 'plans':
      return ctx.repos.plans.get(id)?.project_id;
    case 'cards':
      return findCard(ctx, id).card.project_id;
    case 'columns':
      return findColumn(ctx, id).project_id;
    case 'approvals':
      return ctx.repos.cards.get(ctx.repos.approvals.get(id)?.card_id ?? '')?.project_id;
    case 'runs':
      return ctx.repos.cards.get(ctx.repos.runs.get(id)?.card_id ?? '')?.project_id;
    default:
      return undefined;
  }
}

/** Scoped accounts get an explicit allowlist. Collection handlers must also filter every row. */
export function authorizeProject(ctx: AppContext, request: FastifyRequest, auth: Auth) {
  const path = request.routeOptions.url!;
  const method = request.method === 'HEAD' ? 'GET' : request.method;
  if (auth.kind === 'session' && personal.has(path)) return;
  if (method === 'GET' && shared.has(path)) return;
  if (
    auth.kind === 'token' &&
    ['/api/runners/ws', '/api/runners/session'].includes(path) &&
    auth.token.scopes.includes('runner')
  )
    return;
  const denied = new AppError(403, 'auth.forbidden', 'Keine Projektberechtigung.');
  const key = method + ' ' + path;
  const canReview = review.has(key) && auth.kind === 'session';
  const canRead = method === 'GET' && read.has(path);
  const comment = key === 'POST /api/cards/:id/comments';
  if (!canReview && !canRead && !comment && !develop.has(key) && !manage.has(key)) throw denied;
  const { id } = request.params as { id: string };
  let project;
  try {
    project = projectOf(ctx, path, id);
  } catch (error) {
    if (error instanceof AppError && error.statusCode === 404) throw denied;
    throw error;
  }
  if (!project) throw denied;
  const role = projectRole(ctx, auth, project);
  if (!role) throw denied;
  if (
    canRead ||
    role === 'lead' ||
    (comment && role !== 'viewer') ||
    (role === 'developer' && develop.has(key)) ||
    (role === 'reviewer' && canReview)
  )
    return;
  throw denied;
}
