import { prefsSchema, personalNotificationSchema } from '../notify/prefs.ts';
import { automationPolicySchema, automationCommandSchema } from '@runlane/shared/automation';
import { sentryWatchInput } from '../automation/sources.ts';
/**
 * Schema assignment for the OpenAPI document (HA-1): which Zod schema describes the body, query
 * and success answer of a route. Keyed `METHOD /api/path` (the unversioned pattern, as registered).
 * Routes missing here are listed with a generic object and counted in the report of
 * `pnpm openapi:generate`; adding a route here is optional, adding it to `access.ts` is not.
 */
import { z } from 'zod';
import {
  apiTokenCreateSchema,
  runInputSchema,
  approvalDecisionSchema,
  approvalSchema,
  auditLogSchema,
  cardCommentSchema,
  cardEventSchema,
  cardMoveSchema,
  cardSchema,
  columnSchema,
  columnUpdateSchema,
  commentCreateSchema,
  connectionCreateSchema,
  loginSchema,
  passwordSchema,
  projectCreateSchema,
  projectLimitsSchema,
  projectSchema,
  projectUpdateSchema,
  publicApiTokenSchema,
  publicConnectionSchema,
  publicUserSchema,
  runEventSchema,
  runMessageInputSchema,
  runMessageSchema,
  runSchema,
  runnerSchema,
  setupSchema,
} from '@runlane/shared';
import { lineCommentSchema, MAX_LINE_COMMENTS } from '@runlane/shared/run-diff';
import { diffUploadSchema } from '../runs/diff.ts';
import {
  cardAddSchema,
  cardListQuerySchema,
  cardPatchSchema,
  columnAddSchema,
  positionSchema,
} from '../board/schemas.ts';
import {
  boardViewSchema,
  boardsLinkSchema,
  boardsQuerySchema,
  cardHintsSchema,
  conflictValuesSchema,
  hintResolveSchema,
  hintsResolvedSchema,
  hintSummarySchema,
  conflictViewSchema,
  connectorViewSchema,
  linkBatchResultSchema,
  linkCreateSchema,
  linkUpdateSchema,
  linkViewSchema,
  pageQuerySchema,
  previewViewSchema,
  resolveSchema,
  runViewSchema,
  sourceCreateSchema,
  sourceUpdateSchema,
  sourceViewSchema,
} from '../sync/api-schemas.ts';

export interface RouteSchemas {
  summary?: string;
  body?: z.ZodType;
  query?: z.ZodType;
  /** Success answer: status and body. Default `200` with a generic object. */
  response?: { status: number; schema: z.ZodType };
}

const ok = (schema: z.ZodType, status = 200) => ({ status, schema });
const list = (key: string, item: z.ZodType) => ok(z.object({ [key]: z.array(item) }));
const one = (key: string, item: z.ZodType, status = 200) => ok(z.object({ [key]: item }), status);

export const ROUTE_SCHEMAS: Record<string, RouteSchemas> = {
  'POST /api/auth/setup': { summary: 'Create the first owner', body: setupSchema },
  'POST /api/auth/login': { summary: 'Log in', body: loginSchema },
  'GET /api/auth/me': {
    summary: 'Current account',
    response: ok(z.object({ user: publicUserSchema.nullable() })),
  },
  'POST /api/auth/password': {
    summary: 'Change the own password',
    body: z.object({ current_password: z.string(), new_password: passwordSchema }),
  },
  'GET /api/api-tokens': {
    summary: 'List API tokens',
    response: list('tokens', publicApiTokenSchema),
  },
  'POST /api/api-tokens': {
    summary: 'Create an API token (the secret is returned once)',
    body: apiTokenCreateSchema,
    response: ok(z.object({ token: publicApiTokenSchema, secret: z.string() }), 201),
  },
  'DELETE /api/api-tokens/:id': { summary: 'Delete an API token', response: ok(z.null(), 204) },
  'GET /api/audit-log': {
    summary: 'Audit log, newest first',
    query: z.object({ cursor: z.string().optional(), limit: z.coerce.number().optional() }),
    response: ok(
      z.object({ entries: z.array(auditLogSchema), next_cursor: z.string().nullable() }),
    ),
  },
  'POST /api/runs/:id/input': {
    summary: 'Answer the current run question using its question and optional choice ID',
    // Extra request fields are accepted and stripped by the handler.
    body: runInputSchema.loose(),
  },
  'GET /api/me/notifications': {
    summary: 'Read personal notification preferences',
    response: ok(personalNotificationSchema),
  },
  'PUT /api/me/notifications': {
    summary: 'Save personal notification preferences',
    body: prefsSchema,
    response: ok(personalNotificationSchema),
  },
  'GET /api/projects/:id/automation': { summary: 'Read project automation and orders' },
  'POST /api/projects/:id/automation/preview': {
    summary: 'Preview a policy without dispatch',
    body: automationPolicySchema,
  },
  'PUT /api/projects/:id/automation': {
    summary: 'Save a versioned project policy',
    body: automationPolicySchema,
  },
  'GET /api/cards/:id/automation': { summary: 'Read the current order' },
  'POST /api/cards/:id/automation': {
    summary: 'Commission, pause, resume or revoke an order',
    body: automationCommandSchema,
  },
  'POST /api/plans/:id/automation': {
    summary: 'Delegate an approved plan revision',
    body: z.strictObject({
      revision: z.number().int().positive(),
      policy_version: z.number().int().nonnegative(),
      operation_id: z.string().min(1).max(128),
    }),
  },
  'GET /api/projects/:id/automation/sentry': { summary: 'List project regression monitors' },
  'POST /api/projects/:id/automation/sentry': {
    summary: 'Monitor a named Sentry group and release',
    body: sentryWatchInput,
    response: ok(z.object({}).passthrough(), 201),
  },
  'DELETE /api/projects/:id/automation/sentry/:watchId': {
    summary: 'Revoke regression monitor',
    response: ok(z.null(), 204),
  },
  'GET /api/projects': { summary: 'List projects', response: list('projects', projectSchema) },
  'POST /api/projects': {
    summary: 'Create a project',
    body: projectCreateSchema,
    response: one('project', projectSchema, 201),
  },
  'GET /api/projects/:id': { summary: 'One project', response: one('project', projectSchema) },
  'PATCH /api/projects/:id': {
    summary: 'Change project settings',
    body: projectUpdateSchema,
    response: one('project', projectSchema),
  },
  'PUT /api/projects/:id/limits': {
    summary: 'Set project limits',
    body: projectLimitsSchema,
    response: one('project', projectSchema),
  },
  'GET /api/projects/:id/columns': { summary: 'Columns', response: list('columns', columnSchema) },
  'POST /api/projects/:id/columns': {
    summary: 'Add a column',
    body: columnAddSchema,
    response: one('column', columnSchema, 201),
  },
  'PATCH /api/columns/:id': {
    summary: 'Change a column',
    body: columnUpdateSchema,
    response: one('column', columnSchema),
  },
  'POST /api/columns/:id/move': { summary: 'Move a column', body: positionSchema },
  'GET /api/cards': { summary: 'Cards across projects', query: cardListQuerySchema },
  'GET /api/projects/:id/cards': {
    summary: 'Cards of a project',
    query: cardListQuerySchema,
    response: list('cards', cardSchema),
  },
  'POST /api/projects/:id/cards': {
    summary: 'Create a card',
    body: cardAddSchema,
    response: one('card', cardSchema, 201),
  },
  'PATCH /api/cards/:id': {
    summary:
      'Change a card. With `expected` (version and base values) an outdated change is refused with 409 `board.card_changed`',
    body: cardPatchSchema,
    response: one('card', cardSchema),
  },
  'POST /api/cards/:id/move': {
    summary: 'Move a card to another column',
    body: cardMoveSchema,
    response: one('card', cardSchema),
  },
  'GET /api/cards/:id/comments': {
    summary: 'Comments of a card',
    response: list('comments', cardCommentSchema),
  },
  'POST /api/cards/:id/comments': {
    summary: 'Comment on a card',
    body: commentCreateSchema,
    response: one('comment', cardCommentSchema, 201),
  },
  'GET /api/cards/:id/events': {
    summary: 'Card history',
    response: list('events', cardEventSchema),
  },
  'GET /api/runs/:id': { summary: 'One run', response: one('run', runSchema) },
  'POST /api/cards/:id/attachments': {
    summary: 'Attach a file: raw body as application/octet-stream, name in `?name=`, at most 10 MB',
    query: z.object({ name: z.string() }),
  },
  'GET /api/cards/:id/attachments': { summary: 'Files of a card' },
  'GET /api/attachments/:id': { summary: 'Content of a file; only images are shown inline' },
  'DELETE /api/attachments/:id': { summary: 'Delete a file of a card' },
  'GET /api/runs/:id/attachments/:attachment': {
    summary: 'A file of the card, for the runner that holds the run',
    query: z.object({ epoch: z.number().int().min(0).optional() }),
  },
  'PUT /api/runs/:id/diff': {
    summary: 'Runner: store the changes of its running run',
    body: diffUploadSchema,
  },
  'GET /api/runs/:id/diff': { summary: 'Changes of a run with line numbers, or null' },
  'POST /api/runs/:id/rework': {
    summary: 'Follow-up run with feedback and/or comments on lines of the changes',
    body: z.looseObject({
      feedback: z.string().max(20_000).optional(),
      comments: z.array(lineCommentSchema).max(MAX_LINE_COMMENTS).optional(),
    }),
  },
  'GET /api/runs/:id/events': {
    summary: 'Events of a run',
    response: list('events', runEventSchema),
  },
  'GET /api/runs/:id/messages': {
    summary: 'Hints to the agent of the card of this run, oldest first',
    response: ok(z.object({ messages: z.array(runMessageSchema), waiting_for_check: z.boolean() })),
  },
  'POST /api/runs/:id/messages': {
    summary:
      'Give the agent a hint: `after` with a follow-up once the run finished, `now` by stopping and continuing',
    body: runMessageInputSchema,
  },
  'DELETE /api/runs/:id/messages/:message': {
    summary: 'Withdraw a hint that has not started anything yet',
    response: one('message', runMessageSchema),
  },
  'GET /api/approvals/:id': { summary: 'One approval', response: one('approval', approvalSchema) },
  'POST /api/approvals/:id/decision': {
    summary: 'Decide an approval',
    body: approvalDecisionSchema,
  },
  'GET /api/connections': {
    summary: 'List connections',
    response: list('connections', publicConnectionSchema),
  },
  'POST /api/connections': {
    summary: 'Create a connection',
    body: connectionCreateSchema,
    response: one('connection', publicConnectionSchema, 201),
  },
  'GET /api/runners': { summary: 'List runners', response: list('runners', runnerSchema) },
  'GET /api/team': {
    summary: 'List members and their project roles',
    response: ok(
      z.object({
        oidc: z.boolean(),
        required: z.boolean(),
        without_access: z.array(z.string()),
        members: z.array(
          z.object({
            id: z.string(),
            name: z.string(),
            email: z.string(),
            disabled: z.boolean(),
            subject: z.string().nullable(),
            projects: z.array(z.object({ project_id: z.string(), role: z.string() })),
          }),
        ),
      }),
    ),
  },
  'POST /api/team/migrate-access': {
    summary: 'Assign members without project access to a project',
    body: z.object({
      project_id: z.string(),
      role: z.enum(['viewer', 'developer', 'reviewer', 'lead']),
      user_ids: z.array(z.string()).optional(),
      dry_run: z.boolean().optional(),
    }),
    response: ok(
      z.object({
        dry_run: z.boolean(),
        assigned: z.number(),
        skipped: z.number(),
        remaining: z.number(),
      }),
    ),
  },
  'GET /api/sync/connectors': {
    summary: 'Available sync connectors with their configuration schema',
    response: list('connectors', connectorViewSchema),
  },
  'GET /api/sync/sources': {
    summary: 'List sync sources',
    response: list('sources', sourceViewSchema),
  },
  'POST /api/sync/sources': {
    summary: 'Create a sync source (owner)',
    body: sourceCreateSchema,
    response: one('source', sourceViewSchema, 201),
  },
  'GET /api/sync/sources/:id': {
    summary: 'One sync source',
    response: one('source', sourceViewSchema),
  },
  'PATCH /api/sync/sources/:id': {
    summary: 'Change a sync source',
    body: sourceUpdateSchema,
    response: one('source', sourceViewSchema),
  },
  'DELETE /api/sync/sources/:id': {
    summary: 'Delete a sync source with its sync rows (cards stay)',
    response: ok(z.null(), 204),
  },
  'GET /api/sync/sources/:id/boards': {
    summary: 'Boards found in a source, with their state',
    query: boardsQuerySchema,
    response: ok(
      z.object({ boards: z.array(boardViewSchema), next_cursor: z.string().nullable() }),
    ),
  },
  'POST /api/sync/sources/:id/discover': {
    summary: 'Start board discovery now',
    response: ok(z.object({ run_id: z.string() }), 202),
  },
  'POST /api/sync/sources/:id/boards/link': {
    summary: 'Link several boards at once (existing or new projects)',
    body: boardsLinkSchema,
    response: ok(linkBatchResultSchema, 201),
  },
  'POST /api/sync/sources/:id/boards/:board/ignore': {
    summary: 'Ignore a proposed board',
    response: one('board', boardViewSchema),
  },
  'GET /api/projects/:id/sync-links': {
    summary: 'Sync links of a project',
    response: list('links', linkViewSchema),
  },
  'POST /api/projects/:id/sync-links': {
    summary: 'Link a board to the project',
    body: linkCreateSchema,
    response: one('link', linkViewSchema, 201),
  },
  'GET /api/projects/:id/sync-links/:link': {
    summary: 'One sync link',
    response: one('link', linkViewSchema),
  },
  'PATCH /api/projects/:id/sync-links/:link': {
    summary: 'Change a sync link',
    body: linkUpdateSchema,
    response: one('link', linkViewSchema),
  },
  'DELETE /api/projects/:id/sync-links/:link': {
    summary: 'Remove a sync link (cards stay)',
    response: ok(z.null(), 204),
  },
  'POST /api/projects/:id/sync-links/:link/preview': {
    summary: 'Dry run: planned changes without writing',
    response: ok(previewViewSchema),
  },
  'POST /api/projects/:id/sync-links/:link/run': {
    summary: 'Run the link now',
    response: ok(z.object({ run_id: z.string() }), 202),
  },
  'POST /api/sync/hooks/:link': {
    summary:
      'Webhook entry of a sync link (signature checked by the connector; only schedules a pull)',
    response: ok(z.object({ accepted: z.literal(true) }), 202),
  },
  'POST /api/projects/:id/sync-links/:link/webhook-secret': {
    summary: 'Create or renew the webhook secret of a link (shown once)',
    response: ok(z.object({ url: z.string(), secret: z.string() }), 201),
  },
  'DELETE /api/projects/:id/sync-links/:link/webhook-secret': {
    summary: 'Disable the webhook of a link',
    response: ok(z.null(), 204),
  },
  'GET /api/projects/:id/sync-links/:link/runs': {
    summary: 'Recent runs of a link',
    query: pageQuerySchema,
    response: ok(z.object({ runs: z.array(runViewSchema), next_cursor: z.string().nullable() })),
  },
  'GET /api/projects/:id/sync-conflicts': {
    summary: 'Open sync conflicts of a project',
    query: pageQuerySchema,
    response: ok(
      z.object({ conflicts: z.array(conflictViewSchema), next_cursor: z.string().nullable() }),
    ),
  },
  'GET /api/projects/:id/sync-conflicts/:conflict/values': {
    summary: 'Both current values of an open conflict (text, shortened)',
    response: one('values', conflictValuesSchema),
  },
  'POST /api/projects/:id/sync-conflicts/:conflict/resolve': {
    summary: 'Resolve a conflict for the external or the local side',
    body: resolveSchema,
    response: one('conflict', conflictViewSchema),
  },
  'GET /api/projects/:id/sync-hints': {
    response: ok(hintSummarySchema),
  },
  'GET /api/projects/:id/sync-hints/:card': {
    summary: 'Open sync hints of a card with both current values (text, shortened)',
    response: ok(cardHintsSchema),
  },
  'POST /api/projects/:id/sync-hints/:card/resolve': {
    summary: 'Take over or dismiss sync hints of a card',
    body: hintResolveSchema,
    response: ok(hintsResolvedSchema),
  },
};
