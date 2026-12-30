import type { FastifyRequest } from 'fastify';
import { findCard, findProject, findColumn } from '../board/common.ts';
import type { AppContext } from '../context.ts';
import { AppError } from '../errors.ts';
import type { Auth } from './guard.ts';

/** Issues one-time worker tokens; the handler checks the project of the run (HW-1). */
export const WORKER_TOKEN_ROUTE = 'POST /api/runners/worker-tokens';
/** Changes of a run, from the runner that holds it; the handler checks run and epoch. */
const RUN_DIFF_UPLOAD = 'PUT /api/runs/:id/diff';
/** A file of the card, for the runner that holds the run; the handler checks run and epoch. */
const RUN_ATTACHMENT = 'GET /api/runs/:id/attachments/:attachment';
/** Runner routes about one run: a project-bound token must be of the run's project. */
const RUN_ROUTES = new Set([RUN_DIFF_UPLOAD, RUN_ATTACHMENT]);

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
  // Always present so clients can fail closed when the field is missing; `admin` marks
  // unrestricted callers (owner, unrestricted token) who also see instance-wide controls.
  if (auth && !restricted(auth)) {
    return { permissions: { edit: true, manage: true, review: true, admin: true } };
  }
  const role = auth ? projectRole(ctx, auth, project) : undefined;
  return {
    permissions: {
      admin: false,
      edit: role === 'developer' || role === 'lead',
      manage: role === 'lead',
      review: role === 'reviewer' || role === 'lead',
    },
  };
}

/** Fields of the project defaults that say what runs on a runner: only for lead and owner. */
const COMMAND_FIELDS = ['test_command', 'setup_command'] as const;

/**
 * The project as this caller may see it. Without manage rights the command fields are left out
 * (not blanked), so a client that sends the defaults back does not erase them: `projects.ts`
 * keeps omitted fields on update.
 */
export function projectFor<T extends { id: string; defaults: object }>(
  ctx: AppContext,
  auth: Auth | null,
  project: T,
): T {
  if (auth && permissions(ctx, auth, project.id).permissions.manage) return project;
  const defaults: Record<string, unknown> = { ...project.defaults };
  for (const key of COMMAND_FIELDS) delete defaults[key];
  return { ...project, defaults };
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
  '/api/openapi.json',
  '/api/sync/connectors',
]);
const personal = new Set([
  '/api/auth/logout',
  '/api/auth/me',
  '/api/auth/password',
  '/api/auth/sessions',
  '/api/auth/sessions/:id',
  '/api/me/notifications',
  '/api/me/notifications/push',
  '/api/me/notifications/push/key',
  '/api/me/notifications/push/:id',
]);
const read = new Set([
  '/api/projects/:id/automation',
  '/api/cards/:id/automation',
  '/api/projects/:id',
  '/api/projects/:id/board',
  '/api/projects/:id/people',
  '/api/projects/:id/cards',
  '/api/projects/:id/columns',
  '/api/projects/:id/repos',
  '/api/projects/:id/plans',
  '/api/projects/:id/plan-output',
  '/api/projects/:id/knowledge',
  '/api/plans/:id',
  '/api/projects/:id/sync-links',
  '/api/projects/:id/sync-links/:link',
  '/api/projects/:id/sync-links/:link/runs',
  '/api/cards/:id',
  '/api/cards/:id/comments',
  '/api/cards/:id/events',
  '/api/cards/:id/attachments',
  '/api/attachments/:id',
  '/api/cards/:id/runs',
  '/api/runs/:id',
  '/api/runs/:id/events',
  '/api/runs/:id/diff',
  '/api/runs/:id/messages',
  '/api/runs/:id/stream',
  '/api/approvals/:id',
]);
const develop = new Set([
  'POST /api/projects/:id/cards',
  'POST /api/projects/:id/cards/bulk',
  'POST /api/projects/:id/cost-previews',
  'POST /api/projects/:id/plans',
  'POST /api/projects/:id/plan-output',
  'POST /api/plans/:id/revisions',
  'PATCH /api/cards/:id',
  'PATCH /api/cards/:id/agent-config',
  'POST /api/cards/:id/move',
  'POST /api/cards/:id/attachments',
  'DELETE /api/attachments/:id',
  'POST /api/cards/:id/runs',
  'POST /api/cards/:id/criteria/suggest',
  'POST /api/runs/:id/cancel',
  'POST /api/runs/:id/retry',
  'POST /api/runs/:id/rework',
  'POST /api/runs/:id/input',
  'POST /api/runs/:id/messages',
  'DELETE /api/runs/:id/messages/:message',
]);
const manage = new Set([
  'POST /api/projects/:id/columns',
  'POST /api/projects/:id/knowledge',
  'PUT /api/projects/:id/plan-start-policy',
  'POST /api/plans/:id/approve',
  'POST /api/plans/:id/start',
  'POST /api/plans/:id/dispatch',
  'POST /api/plans/:id/pause',
  'PUT /api/projects/:id/limits',
  'PUT /api/projects/:id/four-eyes',
  'PATCH /api/columns/:id',
  'DELETE /api/columns/:id',
  'POST /api/columns/:id/move',
  // Sync (SY-4): changing links, dry run, run now and conflicts need the lead (or the owner).
  'POST /api/projects/:id/sync-links',
  'PATCH /api/projects/:id/sync-links/:link',
  'DELETE /api/projects/:id/sync-links/:link',
  'POST /api/projects/:id/sync-links/:link/preview',
  'POST /api/projects/:id/sync-links/:link/run',
  // Webhook secret of a link (SY-5): lead and owner.
  'POST /api/projects/:id/sync-links/:link/webhook-secret',
  'DELETE /api/projects/:id/sync-links/:link/webhook-secret',
  'GET /api/projects/:id/sync-conflicts',
  'GET /api/projects/:id/sync-conflicts/:conflict/values',
  'POST /api/projects/:id/sync-conflicts/:conflict/resolve',
  'GET /api/projects/:id/sync-hints',
  'GET /api/projects/:id/sync-hints/:card',
  'POST /api/projects/:id/sync-hints/:card/resolve',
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

export type RouteClass =
  | 'public'
  | 'personal'
  | 'shared'
  | 'runner'
  | 'worker'
  | 'read'
  | 'comment'
  | 'develop'
  | 'manage'
  | 'review'
  | 'owner'
  | 'session'
  | 'global';

/**
 * The permission class of a route, derived from the lists above and the route config. Scoped
 * accounts (members, project-bound tokens) are matched against the lists; everything not listed
 * is `owner`/`session` when the config says so, and otherwise `global`: closed to scoped accounts
 * by default and open only to the owner and unscoped tokens. `route-matrix.test.ts` requires every
 * registered route to resolve here, so a new route must be added to a list, carry a config flag,
 * or be named explicitly there as public/global.
 */
export function routeClass(
  method: string,
  path: string,
  config: { public?: boolean; ownerOnly?: boolean; sessionOnly?: boolean; scopes?: string[] },
): RouteClass {
  if (config.public) return 'public';
  const key = (method === 'HEAD' ? 'GET' : method) + ' ' + path;
  if (key === 'GET /api/runners/ws' || key === 'DELETE /api/runners/session' || RUN_ROUTES.has(key))
    return 'runner';
  if (key === WORKER_TOKEN_ROUTE) return 'worker';
  if (review.has(key)) return 'review';
  if (manage.has(key)) return 'manage';
  if (develop.has(key)) return 'develop';
  if (key === 'POST /api/cards/:id/comments') return 'comment';
  if (key.startsWith('GET ') && read.has(path)) return 'read';
  if (key.startsWith('GET ') && shared.has(path)) return 'shared';
  if (personal.has(path)) return 'personal';
  if (config.ownerOnly) return 'owner';
  if (config.sessionOnly) return 'session';
  return 'global';
}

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
    case 'attachments':
      return ctx.repos.cards.get(ctx.repos.attachments.get(id)?.card_id ?? '')?.project_id;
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
  if (RUN_ROUTES.has(key) && auth.kind === 'token' && auth.token.scopes.includes('runner')) {
    const { id } = request.params as { id: string };
    if (auth.token.project_id === projectOf(ctx, path, id)) return;
    throw denied;
  }
  // Only a project-bound token with write access; the handler matches the project it names.
  if (key === WORKER_TOKEN_ROUTE) {
    if (auth.kind === 'token' && auth.token.scopes.includes('api:write')) return;
    throw denied;
  }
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
