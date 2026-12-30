import { DEFAULT_MAX_COST_USD } from '../runs/costs.ts';
import { ruleFingerprint } from './classification.ts';
import { runHandoffsCurrent } from '../planning/handoffs.ts';
import { sourceGuard, isSourceMandateCurrent } from './sources.ts';
import { createHash } from 'node:crypto';
import type { Card, Actor, Run, Project } from '@runlane/shared';
import { isFinalStatus } from '@runlane/shared';
import {
  defaultAutomationPolicy,
  automationPolicySchema,
  type AutomationPolicy,
  type AutomationIntent,
} from '@runlane/shared/automation';
import type { AppContext } from '../context.ts';
import type { WorkReason } from '@runlane/shared/work-state';
import { AppError } from '../errors.ts';
import { runRepo } from '../new-project/state.ts';

export type Mandate = NonNullable<ReturnType<AppContext['repos']['automation']['byCard']>>;
export const hash = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const stale = () =>
  new AppError(
    409,
    'automation.stale',
    'Der Auftrag oder die Regel hat sich geändert. Bitte neu laden.',
  );
export const scopeError = () =>
  new AppError(409, 'automation.scope', 'Für diese Ausführung fehlt eine gültige Freigabe.');
export function getPolicy(ctx: AppContext, id: string): AutomationPolicy {
  const row = ctx.repos.automation.policies.get(id);
  return row ? automationPolicySchema.parse(row.policy) : { ...defaultAutomationPolicy };
}
export function policyHash(p: AutomationPolicy) {
  return hash({ ...p, paused: false, version: 0 });
}
export function authority(ctx: AppContext, id: string) {
  const rec = ctx.repos.automation.policies.get(id);
  return hash([rec?.activated_at, rec?.activated_by, rec && policyHash(rec.policy)]);
}
export const active = (i: AutomationIntent) => !['done', 'revoked', 'observed'].includes(i.state);
export function isManaged(ctx: AppContext, id: string) {
  const m = ctx.repos.automation.byCard(id);
  return !!m && active(m.intent);
}
export function allowsClosure(ctx: AppContext, id: string) {
  return !isManaged(ctx, id);
}
export function isOwner(ctx: AppContext, actor: Actor) {
  if (!actor.startsWith('user:')) return false;
  const user = ctx.repos.users.get(actor.slice(5));
  return (
    !!user &&
    user.role === 'owner' &&
    !user.must_change_password &&
    !ctx.repos.access.identity(user.id)?.disabled
  );
}
/** The owner's order for the whole project (`pickup.ts`), as opposed to one for a single card. */
export const standing = (p: AutomationPolicy) =>
  p.pickup !== false && (p.mode === 'pr' || p.mode === 'auto');

export function scopeHash(ctx: AppContext, c: Card, project: Project) {
  const repo = c.kind === 'action' ? null : runRepo(ctx, c);
  return hash([
    project.id,
    project.defaults,
    project.rules,
    repo,
    c.title,
    c.body,
    c.kind,
    c.custom_kind,
    c.fields,
    c.agent_config,
    c.acceptance,
    c.depends_on,
    c.external_ref,
    c.schedule,
    c.labels,
    ...ruleFingerprint(ctx, c),
  ]);
}
export function guard(
  ctx: AppContext,
  m: Mandate,
  card: Card,
  p: AutomationPolicy,
  /** A pause only keeps runs waiting; it takes nothing back. */
  despitePause = false,
): WorkReason | null {
  const project = ctx.repos.projects.get(m.project_id);
  if (
    !project ||
    project.archived ||
    card.archived ||
    card.project_id !== project.id ||
    !isOwner(ctx, m.owner)
  )
    return 'revoked';
  if (m.intent.state === 'revoked') return 'revoked';
  if (m.policy_hash !== authority(ctx, project.id) || p.mode === 'off' || p.mode === 'observe')
    return 'policy_changed';
  if (p.valid_until && Date.parse(p.valid_until) <= Date.now()) return 'expired';
  const paused = p.paused || !!ctx.repos.settings.getValue('automation_paused');
  if (m.intent.state === 'paused' || (paused && !despitePause)) return 'paused';
  if (m.scope_hash !== scopeHash(ctx, card, project)) return 'changed';
  if (!sourceGuard(ctx, card) || (m.origin === 'source' && !isSourceMandateCurrent(ctx, card)))
    return 'source_changed';
  if (m.origin === 'plan' && m.intent.run_id && !runHandoffsCurrent(ctx, m.intent.run_id))
    return 'changed';
  if (m.intent.parent_id) {
    const root = ctx.repos.automation.byCard(m.intent.parent_id);
    if (!root || root.root_id !== m.root_id || !active(root.intent)) return 'revoked';
    const parent = ctx.repos.cards.get(root.card_id);
    if (!parent || root.intent.parent_id) return 'revoked';
    const blocked = guard(ctx, root, parent, p, despitePause);
    if (blocked) return blocked;
  }
  return null;
}
function classificationRequest(ctx: AppContext, c: Card) {
  if (c.kind !== 'research' || c.fields.runlane_report_only !== true) return;
  return ctx.repos.cardEvents
    .listByCard(c.id)
    .find((e) => e.actor === 'system' && e.type === 'automation.classify_for');
}
function trustedSuggestion(ctx: AppContext, c: Card, m: Mandate, p: AutomationPolicy) {
  const event = classificationRequest(ctx, c);
  const project = ctx.repos.projects.get(m.project_id);
  return (
    !!p.suggest_missing &&
    !!project &&
    !!event &&
    !m.intent.run_id &&
    m.origin === 'user' &&
    c.project_id === m.project_id &&
    c.fields.runlane_read_only === true &&
    event.payload.card_id === m.card_id &&
    event.payload.root === m.root_id &&
    event.payload.fingerprint === scopeHash(ctx, c, project)
  );
}
export function binding(ctx: AppContext, card: Card) {
  const record = ctx.repos.automation.byCard(card.id);
  if (record) return record;
  const request = classificationRequest(ctx, card);
  if (request) return ctx.repos.automation.byCard(String(request.payload.card_id));
  // An automated review is a separate read-only card. It shares the original mandate.
  if (card.agent_config.profile !== 'reviewer') return;
  const event = ctx.repos.cardEvents
    .listByCard(card.id)
    .find((e) => e.type === 'review_of' && e.actor === 'system');
  if (event) return ctx.repos.automation.byCard(String(event.payload.card_id));
}
export function accounting(ctx: AppContext, root: string) {
  let spent = 0,
    reserved = 0,
    uncertain = false;
  for (const op of ctx.repos.automation.spending(root)) {
    if (!op.run_id) continue;
    const r = ctx.repos.runs.get(op.run_id);
    if (!r || ctx.repos.costs.hold(op.run_id)?.state === 'uncertain') {
      uncertain = true;
      continue;
    }
    if (!isFinalStatus(r.status)) reserved += op.reserved;
    else if (r.usage?.cost_usd != null) spent += Math.ceil(r.usage.cost_usd * 1e6);
    else if (r.started_at && r.executor !== 'fake') uncertain = true;
  }
  return { spent, reserved, uncertain };
}
export function reservedMicros(ctx: AppContext, root: string) {
  const { spent, reserved, uncertain } = accounting(ctx, root);
  return uncertain ? Infinity : spent + reserved;
}
// Called from the same immediate transaction that writes a run. Rework and reviews
// consume the same envelope as the initial attempt and all its required parts.
export function fundRun(ctx: AppContext, c: Card, r: Run, limit: number, commissioned: boolean) {
  const m = binding(ctx, c);
  if (!m || m.intent.reason === 'switched_off') return;
  if (!active(m.intent)) {
    if (
      (r.parent_run_id && ctx.repos.automation.operation('run:' + r.parent_run_id)) ||
      (c.id !== m.card_id && m.intent.state === 'revoked')
    )
      throw scopeError();
    return;
  }
  const p = getPolicy(ctx, c.project_id);
  const bound = ctx.repos.cards.get(m.card_id);
  // During a pause the run is only queued: `claimAllowed` hands it out afterwards.
  if (!bound || guard(ctx, m, bound, p, true)) throw scopeError();
  const limits = ctx.repos.projects.get(m.project_id)?.defaults.limits;
  if (
    (limits?.allowed_executors && !limits.allowed_executors.includes(r.executor)) ||
    (limits?.allowed_models && (!r.model || !limits.allowed_models.includes(r.model)))
  )
    throw scopeError();
  if (
    c.id === m.card_id &&
    !commissioned &&
    (!r.parent_run_id || m.intent.run_id !== r.parent_run_id)
  )
    throw scopeError();
  if (
    c.id !== m.card_id &&
    !(commissioned && trustedSuggestion(ctx, c, m, p)) &&
    !ctx.repos.cardEvents
      .listByCard(c.id)
      .some((e) => e.type === 'review_of' && e.payload.run_id === m.intent.run_id)
  )
    throw scopeError();
  const fake = r.executor === 'fake' && process.env.NODE_ENV === 'test';
  // No budget means no limit: a subscription has no bill that could run away.
  const unlimited = p.budget_usd === null;
  const left = unlimited
    ? Infinity
    : Math.floor(p.budget_usd! * 1e6) - reservedMicros(ctx, m.root_id);
  // A run without its own limit takes a fixed share, so that a budget can still be divided.
  const share = Number.isFinite(limit) ? limit : unlimited ? 0 : DEFAULT_MAX_COST_USD;
  const reserved = fake ? 0 : Math.min(Math.ceil(share * 1e6), left);
  const minimum = Math.ceil(Math.min(c.agent_config.max_cost_usd ?? 0, limit) * 1e6);
  if (!fake && !unlimited && (!(reserved > 0) || reserved < minimum))
    throw new AppError(
      409,
      'automation.budget',
      'Für diesen Auftrag ist kein freies Budget vorhanden.',
    );
  ctx.repos.automation.operations.create({
    card_id: c.id,
    root_id: m.root_id,
    operation: 'run:' + r.id,
    fingerprint: m.scope_hash,
    state: 'allocated',
    run_id: r.id,
    reserved,
  });
  if (c.id === m.card_id)
    ctx.repos.automation.update(m.id, {
      intent: { ...m.intent, run_id: r.id, state: 'queued', reason: 'queued' },
      due: new Date().toISOString(),
    });
  return fake || reserved === 0 ? undefined : reserved / 1e6;
}
export function dependencies(ctx: AppContext, c: Card): WorkReason | null {
  for (const id of c.depends_on) {
    const other = ctx.repos.cards.get(id);
    if (!other || other.archived || other.project_id !== c.project_id) return 'dependency_missing';
    const prev = ctx.repos.automation.byCard(id);
    if (prev && prev.intent.state !== 'observed') {
      if (prev.intent.state !== 'done') return 'dependency';
      // The owner's word that it is done counts, whatever became of its pull request.
      if (prev.intent.reason === 'completed') continue;
      if (prev.scope_hash !== scopeHash(ctx, other, ctx.repos.projects.get(other.project_id)!))
        return 'dependency_missing';
    } else if (ctx.repos.columns.get(other.column_id)?.role !== 'done') return 'dependency';
    if (other.kind === 'code' && c.kind === 'code' && other.pr && other.pr.state !== 'merged')
      return 'dependency';
    if (prev?.intent.state === 'done' && other.kind === 'code' && c.kind === 'code' && !other.pr)
      return 'dependency_missing';
  }
  return null;
}
/** A run that waits on a card the owner put aside: no agent takes it, so it takes no place. */
export const setAside = (ctx: AppContext, r: Run) =>
  r.status === 'queued' && !!ctx.repos.automation.byCard(r.card_id)?.intent.held;
export function claimAllowed(ctx: AppContext, c: Card, r: Run) {
  const op = ctx.repos.automation.operation('run:' + r.id);
  if (!op) return true;
  const m = binding(ctx, c);
  if (!m || !active(m.intent) || m.root_id !== op.root_id || m.scope_hash !== op.fingerprint)
    return false;
  const bound = ctx.repos.cards.get(m.card_id);
  const p = getPolicy(ctx, m.project_id);
  // Put aside before an agent took it up.
  if (m.intent.held && c.id === m.card_id) return false;
  if (
    c.id !== m.card_id &&
    (c.agent_config.profile !== 'reviewer' || !!classificationRequest(ctx, c)) &&
    !trustedSuggestion(ctx, c, m, p)
  )
    return false;
  return (
    !!bound &&
    (m.origin === 'plan' || !dependencies(ctx, bound)) &&
    !guard(ctx, m, bound, p) &&
    (p.budget_usd === null || reservedMicros(ctx, m.root_id) <= Math.floor(p.budget_usd * 1e6))
  );
}
