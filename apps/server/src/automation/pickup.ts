/**
 * With the automation of a project switched on, the ready column is the work list: its code cards
 * are taken one after the other, without a click per card.
 */
import type { Card } from '@runlane/shared';
import type { AppContext } from '../context.ts';
import { sourceGuard } from './sources.ts';
import { getPolicy, isOwner } from './store.ts';

const RANK = { hoch: 0, mittel: 1, niedrig: 2 };

/**
 * Whether a person or the owner's own repository put the card there. Cards of an agent and issues
 * of strangers wait until a person moves them to the ready column.
 */
function trusted(ctx: AppContext, card: Card): boolean {
  const events = ctx.repos.cardEvents.listByCard(card.id);
  const last = events.filter((e) => e.type === 'created' || e.type === 'moved').at(-1);
  if (last?.type === 'moved' && last.payload.reason !== 'move') return false;
  if (last?.actor.startsWith('user:')) return true;
  return !!last?.actor.startsWith('sync:') && card.external_ref?.type === 'git-files';
}

/** The next card to commission in a project, or `null` if there is none or work is under way. */
export function nextPickup(ctx: AppContext, projectId: string) {
  const row = ctx.repos.automation.policies.get(projectId);
  const p = getPolicy(ctx, projectId);
  if (!row || p.pickup === false || p.paused || (p.mode !== 'pr' && p.mode !== 'auto')) return null;
  if (p.valid_until && Date.parse(p.valid_until) <= Date.now()) return null;
  if (ctx.repos.settings.getValue('automation_paused')) return null;
  if (ctx.repos.projects.get(projectId)?.archived !== false) return null;
  if (!isOwner(ctx, row.activated_by)) return null;
  const orders = new Map(ctx.repos.automation.inProject(projectId).map((m) => [m.card_id, m]));
  for (const { intent } of orders.values()) {
    if (['queued', 'running'].includes(intent.state)) return null;
    // Checks of a pull request may take for ever; only a review by an agent occupies a runner.
    if (intent.state === 'review' && intent.reason === 'review_pending') return null;
    // A card that waits for another one or for its time must not keep the others waiting.
    if (intent.state === 'waiting' && !['dependency', 'scheduled'].includes(intent.reason))
      return null;
  }
  const ready = ctx.repos.columns
    .listByProject(projectId)
    .filter((c) => c.role === 'todo')
    .map((c) => c.id);
  if (!ready.length) return null;
  const candidates = ctx.repos.cards
    .readyCode(projectId, ready)
    .sort(
      (a, b) =>
        RANK[a.priority] - RANK[b.priority] || (a.sort < b.sort ? -1 : a.sort > b.sort ? 1 : 0),
    );
  for (const { id } of candidates) {
    const intent = orders.get(id)?.intent;
    if (intent && !(intent.state === 'decision' && intent.reason === 'policy_changed')) continue;
    const card = ctx.repos.cards.get(id);
    if (!card || card.agent_config.profile === 'reviewer' || ctx.repos.plans.stepForCard(id))
      continue;
    if (trusted(ctx, card) && sourceGuard(ctx, card))
      return { card, owner: row.activated_by, policy: p };
  }
  return null;
}
