import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { Actor, CardComment, Job, Run, ServerEvent } from '@runlane/shared';
import { z } from 'zod';
import { randomToken } from '../auth/tokens.ts';
import { createCard } from '../board/cards.ts';
import { apiCard, cardRef, type ApiCard } from '../board/common.ts';
import type { AppContext } from '../context.ts';
import { AppError, notFound } from '../errors.ts';
import { revision } from '../flows/http.ts';
import { ISSUE_SYNC_ACTOR } from '../issues/actor.ts';

export const WEBHOOK_TYPE = 'automation_webhook';
export const DELIVERY_JOB = 'automation.webhook_delivery';
const MAX_ENDPOINTS = 20;
const LEASE_MS = 30_000;
/** One delivery pass starts no further request after this long; the rest follows next time. */
const CYCLE_MS = 30_000;
const TTL_MS = 30 * 24 * 60 * 60_000;
const SIGNING_WINDOW = 300;
/** A sender may repeat an event id with a new signature; duplicates are recognised this long. */
export const INBOX_DAYS = 180;
const events = z.enum(['question.requested', 'run.failed', 'review.requested']);
const state = z.enum(['queued', 'sending', 'delivered', 'failed', 'cancelled', 'unknown']);
const targetPath = z
  .string()
  .regex(/^\/webhook\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+$/)
  .max(300);
const outbound = z.object({
  direction: z.literal('outbound'),
  project_id: z.string().min(1),
  connection_id: z.string().min(1),
  path: targetPath,
  events: z.array(events).min(1).max(3),
});
const inbound = z.object({ direction: z.literal('inbound'), project_id: z.string().min(1) });
export const endpointInput = z.discriminatedUnion('direction', [
  outbound.strict(),
  inbound.strict(),
]);
const endpointStored = z.discriminatedUnion('direction', [
  outbound.extend({ tenant: z.string() }),
  inbound,
]);
const draft = z.strictObject({
  version: z.literal(1),
  type: z.literal('draft.requested'),
  id: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/),
  title: z.string().trim().min(1).max(300),
  body: z.string().max(20_000).default(''),
});
const eventPayload = z.object({
  id: z.string(),
  type: events,
  version: z.literal(1),
  occurred_at: z.string(),
  project_id: z.string(),
  card_id: z.string(),
  path: z.string(),
  run_id: z.string().optional(),
});
const delivery = z.object({
  endpoint_id: z.string(),
  state,
  status_code: z.number().nullable(),
  event: eventPayload,
  finished_at: z.string().nullable(),
  binding: z.object({ destination: z.string(), content: z.string() }).optional(),
});
type Delivery = z.output<typeof delivery>;
type Notice = {
  key: string;
  type: z.output<typeof events>;
  project_id: string;
  card_id: string;
  run_id?: string;
  path?: string;
};

const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const deliveryId = (endpointId: string, key: string) => `delivery_${hash(`${endpointId}/${key}`)}`;
const noProject = () =>
  new AppError(409, 'automation-links.project', 'Das Zielprojekt ist nicht verfügbar.');
const missingTenant = () =>
  new AppError(409, 'automation-links.n8n_connection', 'Zuerst den n8n-Cloud-Zugang prüfen.');

export function signWebhook(secret: string, timestamp: string, body: Buffer | string) {
  return `sha256=${createHmac('sha256', secret).update(timestamp).update('.').update(body).digest('hex')}`;
}

function validSignature(secret: string, body: Buffer, timestamp: unknown, signature: unknown) {
  if (
    typeof timestamp !== 'string' ||
    !/^\d{10}$/.test(timestamp) ||
    typeof signature !== 'string' ||
    !/^sha256=[a-f0-9]{64}$/.test(signature)
  )
    return false;
  if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > SIGNING_WINDOW) return false;
  return timingSafeEqual(Buffer.from(signature), Buffer.from(signWebhook(secret, timestamp, body)));
}

function tenantOf(ctx: AppContext, id: string): string {
  const row = ctx.repos.connections.get(id);
  const tenant = row?.config['tenant'];
  if (
    row?.type !== 'n8n' ||
    row.status !== 'ok' ||
    typeof tenant !== 'string' ||
    !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(tenant)
  )
    throw missingTenant();
  return tenant;
}

export function createEndpoint(
  ctx: AppContext,
  actor: Actor,
  input: z.output<typeof endpointInput>,
) {
  if (ctx.repos.projects.get(input.project_id)?.archived !== false) throw noProject();
  if (ctx.repos.connections.listByType(WEBHOOK_TYPE).length >= MAX_ENDPOINTS)
    throw new AppError(409, 'automation-links.limit', 'Höchstens 20 Webhook-Endpunkte.');
  const config =
    input.direction === 'outbound'
      ? { ...input, events: [...new Set(input.events)], tenant: tenantOf(ctx, input.connection_id) }
      : input;
  const secret = randomToken('rlwh_');
  const row = ctx.connections.create(
    { type: WEBHOOK_TYPE, name: config.direction, secret, config },
    actor,
  );
  return { endpoint: { id: row.id, ...config }, secret };
}

export function listEndpoints(ctx: AppContext) {
  return ctx.repos.connections.listByType(WEBHOOK_TYPE).flatMap((row) => {
    const parsed = endpointStored.safeParse(row.config);
    return parsed.success ? [{ id: row.id, ...parsed.data }] : [];
  });
}

export function deleteEndpoint(ctx: AppContext, actor: Actor, id: string) {
  if (ctx.repos.connections.get(id)?.type !== WEBHOOK_TYPE) throw notFound();
  ctx.connections.delete(id, actor);
}

export const incomingPath = (id: string) => `/api/automation/webhooks/incoming/${id}`;

export function receive(
  ctx: AppContext,
  id: string,
  headers: Record<string, unknown>,
  body: Buffer,
) {
  const row = ctx.repos.connections.get(id);
  const config = inbound.safeParse(row?.config);
  if (row?.type !== WEBHOOK_TYPE || !config.success) throw notFound();
  const secret = ctx.connections.getSecret(id, {
    actor: 'system',
    purpose: 'automation-webhook.verify',
  });
  if (!validSignature(secret, body, headers['x-runlane-timestamp'], headers['x-runlane-signature']))
    throw new AppError(
      401,
      'automation-links.signature',
      'Ungültige Webhook-Signatur oder Zeitstempel.',
    );
  let value: unknown;
  try {
    value = JSON.parse(body.toString('utf8'));
  } catch {
    throw new AppError(400, 'common.validation', 'Ungültiges JSON.');
  }
  const event = draft.parse(value);
  const key = `automation.inbox.${hash(`${id}/${event.id}`)}`;
  // Repeated serialisations of the same logical payload are accepted under the same event ID.
  const digest = hash(JSON.stringify(event));
  return ctx.db.transaction(() => {
    const previous = ctx.repos.eventMarks.findByKey(key)?.value as
      { card_id: string; digest: string } | undefined;
    if (previous) {
      if (previous.digest !== digest)
        throw new AppError(
          409,
          'automation-links.conflict',
          'Diese Ereignis-ID gehört zu einem anderen Inhalt.',
        );
      return { card_id: previous.card_id, duplicate: true };
    }
    const project = ctx.repos.projects.get(config.data.project_id);
    if (!project || project.archived) throw noProject();
    const columns = ctx.repos.columns
      .listByProject(project.id)
      .filter((column) => column.trigger?.on_enter !== 'start_run');
    const column =
      columns.find((col) => col.role === 'backlog') ?? columns.find((col) => col.role === 'todo');
    if (!column)
      throw new AppError(
        409,
        'automation-links.column',
        'Das Projekt braucht eine offene Spalte ohne Startautomatik.',
      );
    const card = createCard(
      ctx,
      project,
      {
        column_id: column.id,
        title: ctx.redactor.redact(event.title),
        body: ctx.redactor.redact(event.body),
      },
      ISSUE_SYNC_ACTOR,
    );
    const linked = ctx.repos.cards.update(card.id, {
      external_ref: { provider: 'webhook', type: 'draft', id: event.id },
    })!;
    ctx.repos.eventMarks.add(key, { card_id: card.id, digest }, INBOX_DAYS);
    ctx.repos.auditLog.create({
      actor: 'system',
      action: 'automation-webhook.received',
      target: card.id,
      details: { endpoint_id: id, project_id: project.id, event_id: event.id },
    });
    ctx.events.publish({
      type: 'card.updated',
      project_id: project.id,
      data: { card: apiCard(project, linked), actor: ISSUE_SYNC_ACTOR },
    });
    return { card_id: card.id, duplicate: false };
  });
}

function noticeOf(ctx: AppContext, event: ServerEvent): Notice | null {
  const project_id = event.project_id;
  if (!project_id || ctx.repos.projects.get(project_id)?.archived !== false) return null;
  if (event.type === 'card.commented') {
    const { card_id, comment } = event.data as { card_id: string; comment: CardComment };
    if (comment.kind === 'question')
      return { project_id, card_id, key: `question/${comment.id}`, type: 'question.requested' };
  }
  if (event.type === 'run.updated') {
    const { run } = event.data as { run: Run };
    if (run.status === 'failed' || run.status === 'timed_out')
      return {
        project_id,
        card_id: run.card_id,
        run_id: run.id,
        key: `failure/${run.id}`,
        path: `/runs/${run.id}`,
        type: 'run.failed',
      };
  }
  if (event.type === 'approval.requested') {
    const { approval_id } = event.data as { approval_id: string };
    const approval = ctx.repos.approvals.get(approval_id);
    if (approval)
      return {
        project_id,
        card_id: approval.card_id,
        run_id: approval.run_id,
        key: `approval/${approval_id}`,
        path: `/approvals/${approval_id}`,
        type: 'review.requested',
      };
  }
  if (event.type === 'git.pull_request_opened') {
    const { card_id, url, run_id } = event.data as { card_id: string; url: string; run_id: string };
    return { project_id, card_id, run_id, key: `pull/${card_id}/${url}`, type: 'review.requested' };
  }
  if (event.type === 'card.moved') {
    const { card, actor } = event.data as { card: ApiCard; actor: Actor };
    if (
      !card.pr &&
      actor.startsWith('agent:') &&
      ctx.repos.columns.get(card.column_id)?.role === 'review'
    ) {
      const run_id = actor.slice('agent:'.length);
      return {
        project_id,
        card_id: card.id,
        run_id,
        key: `review/${run_id}`,
        type: 'review.requested',
      };
    }
  }
  return null;
}

export function enqueueDelivery(ctx: AppContext, change: ServerEvent) {
  const notice = noticeOf(ctx, change);
  if (!notice) return;
  const project = ctx.repos.projects.get(notice.project_id);
  const card = ctx.repos.cards.get(notice.card_id);
  if (!project || !card || card.archived) return;
  const {
    key,
    path = `/projects/${encodeURIComponent(project.slug)}/${encodeURIComponent(cardRef(project, card))}`,
    ...fields
  } = notice;
  const occurred_at = new Date().toISOString();
  for (const endpoint of listEndpoints(ctx)) {
    if (
      endpoint.direction !== 'outbound' ||
      endpoint.project_id !== notice.project_id ||
      !endpoint.events.includes(notice.type)
    )
      continue;
    const id = deliveryId(endpoint.id, key);
    if (ctx.repos.jobs.get(id)) continue;
    const event = eventPayload.parse({
      id: `event_${hash(key)}`,
      version: 1,
      occurred_at,
      path,
      ...fields,
    });
    let destination: string;
    try {
      destination = endpointRevision(ctx, endpoint);
    } catch {
      continue;
    }
    ctx.repos.jobs.create({
      id,
      type: DELIVERY_JOB,
      run_at: occurred_at,
      payload: {
        endpoint_id: endpoint.id,
        state: 'queued',
        status_code: null,
        finished_at: null,
        event,
        binding: { destination, content: hash(JSON.stringify(event)) },
      },
    });
  }
}

const readDelivery = (job: Job) => delivery.parse(job.payload);
type OutboundEndpoint = Extract<
  ReturnType<typeof listEndpoints>[number],
  { direction: 'outbound' }
>;

function endpointRevision(ctx: AppContext, endpoint: OutboundEndpoint) {
  return hash(
    JSON.stringify([endpoint, revision(ctx, endpoint.id), revision(ctx, endpoint.connection_id)]),
  );
}

export function deliveryHistory(ctx: AppContext) {
  return ctx.repos.jobs.recentByType(DELIVERY_JOB, 100).map((job) => {
    const { binding, ...data } = readDelivery(job);
    const legacy = !binding && job.attempts > 0 && ['failed', 'queued'].includes(data.state);
    return {
      id: job.id,
      attempts: job.attempts,
      next_at: job.run_at,
      error: legacy ? 'unconfirmed' : job.last_error,
      ...data,
      state: legacy ? 'unknown' : data.state,
    };
  });
}

export function replay(ctx: AppContext, actor: Actor, id: string) {
  const job = ctx.repos.jobs.get(id);
  if (job?.type !== DELIVERY_JOB) throw notFound();
  const data = readDelivery(job);
  if (data.state !== 'failed' || !data.binding || job.last_error !== 'connection')
    throw new AppError(
      409,
      'automation-links.retry_state',
      'Nur fehlgeschlagene Zustellungen können wiederholt werden.',
    );
  const endpoint = listEndpoints(ctx).find((candidate) => candidate.id === data.endpoint_id);
  if (
    endpoint?.direction !== 'outbound' ||
    data.binding.destination !== endpointRevision(ctx, endpoint) ||
    tenantOf(ctx, endpoint.connection_id) !== endpoint.tenant ||
    ctx.repos.projects.get(endpoint.project_id)?.archived !== false
  )
    throw missingTenant();
  ctx.db.transaction(
    () => {
      if (ctx.repos.jobs.get(id)?.payload.state !== 'failed')
        throw new AppError(
          409,
          'automation-links.retry_state',
          'Die Zustellung wurde bereits geändert.',
        );
      ctx.repos.jobs.update(id, {
        attempts: 0,
        last_error: null,
        run_at: new Date().toISOString(),
        lease_until: null,
        payload: { ...data, state: 'queued', status_code: null, finished_at: null },
      });
      ctx.repos.auditLog.create({
        actor,
        action: 'automation-webhook.replayed',
        target: id,
        details: { event_id: data.event.id },
      });
    },
    { behavior: 'immediate' },
  );
}

function settle(
  ctx: AppContext,
  job: Job,
  data: Delivery,
  outcome: z.output<typeof state>,
  http: number | null,
  error: string | null,
  now: number,
) {
  const finished_at = outcome === 'unknown' ? null : new Date(now).toISOString();
  ctx.db.transaction(() => {
    ctx.repos.jobs.update(job.id, {
      lease_until: null,
      last_error: error,
      payload: { ...data, state: outcome, status_code: http, finished_at },
    });
    ctx.repos.auditLog.create({
      actor: 'system',
      action: 'automation-webhook.delivery',
      target: job.id,
      details: {
        endpoint_id: data.endpoint_id,
        event_id: data.event.id,
        attempt: job.attempts,
        state: outcome,
        status_code: http,
        error,
      },
    });
  });
}

/** Recover interrupted claims from disk without replaying possible workflow writes. */
export function deliveryWorker(ctx: AppContext) {
  let active: Promise<void> | null = null;
  const stopping = new AbortController();

  async function send(job: Job, data: Delivery, now: number) {
    const endpoint = listEndpoints(ctx).find((value) => value.id === data.endpoint_id);
    if (
      endpoint?.direction !== 'outbound' ||
      endpoint.project_id !== data.event.project_id ||
      !endpoint.events.includes(data.event.type) ||
      ctx.repos.projects.get(endpoint.project_id)?.archived !== false
    ) {
      settle(ctx, job, data, 'cancelled', null, 'endpoint', now);
      return;
    }
    const binding = data.binding;
    let secret: string;
    try {
      if (tenantOf(ctx, endpoint.connection_id) !== endpoint.tenant) throw missingTenant();
      if (!binding || binding.destination !== endpointRevision(ctx, endpoint)) {
        settle(ctx, job, data, 'cancelled', null, 'endpoint', now);
        return;
      }
      secret = ctx.connections.getSecret(endpoint.id, {
        actor: 'system',
        purpose: 'automation-webhook.deliver',
      });
    } catch {
      settle(ctx, job, data, 'failed', null, 'connection', now);
      return;
    }
    const timestamp = String(Math.floor(now / 1000));
    const body = JSON.stringify(data.event);
    if (binding.content !== hash(body)) {
      settle(ctx, job, data, 'cancelled', null, 'endpoint', now);
      return;
    }
    let status: number | null = null;
    try {
      const response = await ctx.fetcher(
        `https://${endpoint.tenant}.app.n8n.cloud${endpoint.path}`,
        {
          method: 'POST',
          redirect: 'manual',
          signal: AbortSignal.any([AbortSignal.timeout(10_000), stopping.signal]),
          body,
          headers: {
            'Content-Type': 'application/json',
            'X-Runlane-Timestamp': timestamp,
            'X-Runlane-Signature': signWebhook(secret, timestamp, body),
            'X-Runlane-Event-Id': data.event.id,
          },
        },
      );
      status = response.status;
      await response.body?.cancel().catch(() => {});
    } catch {
      // n8n workflow code may have run before the acknowledgement was lost.
    }
    if (status !== null && status >= 200 && status < 300) {
      settle(ctx, job, data, 'delivered', status, null, now);
      return;
    }
    settle(ctx, job, data, 'unknown', status, 'unconfirmed', now);
  }

  async function cycle(now: number) {
    const time = new Date(now).toISOString();
    ctx.repos.jobs.pruneWebhookHistory(DELIVERY_JOB, new Date(now - TTL_MS).toISOString());
    const deadline = Date.now() + CYCLE_MS;
    for (const original of ctx.repos.jobs.webhookDue(DELIVERY_JOB, time, 25)) {
      // Unclaimed deliveries stay queued.
      if (stopping.signal.aborted || Date.now() >= deadline) break;
      const started = Math.max(now, Date.now());
      const job = ctx.db.transaction(
        () => {
          const current = ctx.repos.jobs.get(original.id);
          if (!current || (current.lease_until && current.lease_until > time)) return;
          const data = readDelivery(current);
          if (data.state === 'sending' || (data.state === 'queued' && current.attempts > 0)) {
            settle(ctx, current, data, 'unknown', null, 'unconfirmed', started);
            return;
          }
          if (data.state !== 'queued') return;
          if (!data.binding) {
            settle(ctx, current, data, 'cancelled', null, 'endpoint', started);
            return;
          }
          return ctx.repos.jobs.update(current.id, {
            attempts: current.attempts + 1,
            lease_until: new Date(started + LEASE_MS).toISOString(),
            payload: { ...data, state: 'sending' },
          });
        },
        { behavior: 'immediate' },
      );
      if (job) await send(job, readDelivery(job), started);
    }
  }
  return {
    tick(now = Date.now()) {
      if (active) return active;
      active = cycle(now).finally(() => {
        active = null;
      });
      return active;
    },
    async idle() {
      await active;
    },
    /** For the shutdown: aborts the request in flight (stays `unknown`) and starts no more. */
    async stop() {
      stopping.abort();
      await active;
    },
  };
}
