import type { Card } from '@runlane/shared';
import { z } from 'zod';
import type { AppContext } from '../context.ts';
import { compose } from '../flows/outbox.ts';
import { digest } from '../flows/http.ts';
import { linkFor } from '../flows/links.ts';
import { unsentMark } from '../sync/engine/leads.ts';
import { getPolicy, guard } from './store.ts';
import { AppError } from '../errors.ts';

const QUEUE = 'feedback:queue';
const key = (id: string) => 'feedback:' + id;
const supported = ['jira', 'linear'];
const stamp = z.object({
  root: z.string(),
  policy: z.number(),
  link: z.string(),
  created: z.number(),
  receipt: z.string().optional(),
  attempt: z.number(),
  next: z.number(),
});
type Op = NonNullable<ReturnType<AppContext['repos']['automation']['operation']>>;
const read = (op: Op) => stamp.parse(JSON.parse(op.fingerprint));
function received(ctx: AppContext, op: Op) {
  const receipt = read(op).receipt;
  return receipt && ctx.repos.settings.findByKey('flow.send.' + receipt)?.value;
}
export function feedbackState(ctx: AppContext, c: Card) {
  const ref = c.external_ref;
  if (!ref) return null;
  const provider = ref.provider === 'sync' ? ref.type : ref.provider;
  if (ref.provider === 'sync') {
    const item = ctx.repos.syncItems.listByCard(c.id).find((v) => v.link_id === ref['link_id']);
    const link = item && ctx.repos.syncLinks.get(item.link_id);
    if (!link || link.direction !== 'two_way') return { provider, state: 'disabled' };
    if (link.status !== 'active' || ctx.repos.syncSources.get(link.source_id)?.status !== 'active')
      return { provider, state: 'blocked' };
    const statuses = Object.entries(item.base_hashes)
      .filter(([field]) => field.startsWith(unsentMark('')))
      .map(([, value]) => value.split(':')[0]);
    if (statuses.includes('unknown_status')) return { provider, state: 'unsupported' };
    const delivery = ctx.repos.syncOutbox.findByItem(item.id);
    if (
      delivery?.state === 'dead' ||
      delivery?.state === 'rejected' ||
      statuses.some((x) => x === 'gone' || x === 'review_rejected')
    )
      return { provider, state: 'blocked' };
    return { provider, state: delivery || statuses.length ? 'pending' : 'managed' };
  }
  if (provider === 'github' && ref.type === 'issue') {
    const mode = ctx.repos.projects.get(c.project_id)?.defaults.issue_sync;
    return { provider, state: mode === 'two_way' ? 'managed' : 'disabled' };
  }
  if (!supported.includes(provider)) return { provider, state: 'unsupported' };
  const run = ctx.repos.automation.byCard(c.id)?.intent.run_id;
  const op = run && ctx.repos.automation.operation(key(run));
  if (op) {
    const evidence = received(ctx, op);
    return {
      provider,
      state: evidence === 'done' ? 'sent' : evidence === 'pending' ? 'uncertain' : op.state,
    };
  }
  if (!getPolicy(ctx, c.project_id).source_feedback) return { provider, state: 'disabled' };
  return { provider, state: linkFor(ctx, c.id) ? 'managed' : 'blocked' };
}

// Called inside the same transaction that records the verified completion.
// Scheduling never posts a comment. A second close event finds the same receipt.
export function scheduleFeedback(ctx: AppContext, c: Card, runId: string) {
  const a = ctx.repos.automation;
  if (!c.external_ref || !supported.includes(c.external_ref.provider) || a.operation(key(runId)))
    return;
  const policy = getPolicy(ctx, c.project_id);
  const m = a.byCard(c.id);
  const link = linkFor(ctx, c.id);
  if (
    !policy.source_feedback ||
    !link ||
    !m ||
    m.intent.state !== 'done' ||
    m.intent.run_id !== runId
  )
    return;
  a.operations.create({
    card_id: c.id,
    root_id: QUEUE,
    operation: key(runId),
    run_id: runId,
    state: 'pending',
    fingerprint: JSON.stringify({
      root: m.root_id,
      policy: policy.version,
      link: digest(link),
      created: Date.now(),
      attempt: 0,
      next: 0,
    }),
  });
}

function permitted(ctx: AppContext, op: Op) {
  const a = ctx.repos.automation;
  const card = ctx.repos.cards.get(op.card_id);
  if (
    !card ||
    card.archived ||
    !op.run_id ||
    !card.external_ref ||
    !supported.includes(card.external_ref.provider)
  )
    return;
  const m = a.byCard(card.id);
  const p = getPolicy(ctx, card.project_id);
  const project = ctx.repos.projects.get(card.project_id);
  const link = linkFor(ctx, card.id);
  const run = ctx.repos.runs.get(op.run_id);
  const expected = read(op);
  if (
    !m ||
    m.root_id !== expected.root ||
    m.intent.run_id !== op.run_id ||
    m.intent.state !== 'done' ||
    !project ||
    project.defaults.independent_approval ||
    project.defaults.four_eyes ||
    !p.source_feedback ||
    p.version !== expected.policy ||
    !link ||
    link.item !== card.external_ref.id ||
    expected.link !== digest(link) ||
    ctx.repos.connections.get(link.connection)?.type !== card.external_ref.provider ||
    run?.status !== 'succeeded' ||
    run.card_id !== card.id ||
    guard(ctx, m, card, p) ||
    Date.now() - expected.created > 86_400_000
  )
    return;
  return { actor: m.owner, connection: link.connection };
}

function finish(ctx: AppContext, op: Op, state: 'sent' | 'uncertain' | 'blocked') {
  const a = ctx.repos.automation;
  const row = a.operation(op.operation);
  if (!row || row.fingerprint !== op.fingerprint || row.root_id !== QUEUE) return;
  a.operations.update(op.id, { root_id: 'feedback:closed', state });
  const c = ctx.repos.cards.get(op.card_id);
  if (!c) return;
  ctx.repos.cardEvents.create({
    card_id: c.id,
    type: 'automation.feedback',
    actor: 'system',
    payload: { state, run_id: op.run_id },
  });
  ctx.events.publish({
    type: 'automation.updated',
    project_id: c.project_id,
    data: { card_id: c.id },
  });
}

async function deliver(ctx: AppContext, op: Op, signal?: AbortSignal) {
  const a = ctx.repos.automation;
  const prev = received(ctx, op);
  if (prev === 'done') return finish(ctx, op, 'sent');
  if (prev === 'pending') return finish(ctx, op, 'uncertain');
  if (prev === 'released') return finish(ctx, op, 'blocked');
  const before = permitted(ctx, op);
  if (!before) return finish(ctx, op, 'blocked');
  let reserved = op;
  try {
    // Always reread the source version. No title, body, PR link or agent output
    // is copied into the comment. The original verified destination is mandatory.
    const delivery = await compose(
      ctx,
      before.actor,
      { card: op.card_id, connection: before.connection, text: 'Runlane · Auftrag abgeschlossen.' },
      true,
    );
    if (signal?.aborted) return;
    const current = a.operation(op.operation);
    if (!current || current.root_id !== QUEUE || current.fingerprint !== op.fingerprint) return;
    const fresh = permitted(ctx, op);
    if (
      !fresh ||
      fresh.actor !== before.actor ||
      fresh.connection !== before.connection ||
      delivery.preview.review
    )
      return finish(ctx, op, 'blocked');
    reserved = a.operations.update(op.id, {
      fingerprint: JSON.stringify({ ...read(op), receipt: delivery.preview.operation }),
    })!;
    await delivery.deliver(fresh.actor);
    finish(ctx, reserved, 'sent');
  } catch (error) {
    const outcome = received(ctx, reserved);
    if (outcome === 'done') return finish(ctx, reserved, 'sent');
    if (outcome === 'pending') return finish(ctx, reserved, 'uncertain');
    const current = a.operation(op.operation);
    if (!current || current.root_id !== QUEUE || current.fingerprint !== reserved.fingerprint)
      return;
    const prior = read(op);
    // Only transient reads are retryable. Once delivery began the shared outbox
    // owns reconciliation, even when the response was lost during shutdown.
    if (
      reserved === op &&
      error instanceof AppError &&
      error.statusCode >= 500 &&
      prior.attempt < 2
    ) {
      prior.next = Date.now() + 60_000 * 2 ** prior.attempt++;
      a.operations.update(op.id, { fingerprint: JSON.stringify(prior) });
      return;
    }
    finish(ctx, reserved, 'blocked');
  }
}
export async function pollFeedback(ctx: AppContext, signal?: AbortSignal) {
  for (const op of ctx.repos.automation
    .spending(QUEUE)
    .filter((x) => read(x).next <= Date.now())
    .slice(0, 20)) {
    if (signal?.aborted) return;
    await deliver(ctx, op, signal);
  }
}
