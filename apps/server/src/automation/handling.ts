/**
 * What the owner does with a card that has an order: the owner's action always wins. Also what
 * switching the automation off and on, editing and archiving do to the order.
 */
import { DECIDE_ALONE } from '@runlane/prompts';
import { isFinalStatus, type Actor, type Card, type ColumnRole, type Run } from '@runlane/shared';
import type { AutomationIntent, AutomationPolicy } from '@runlane/shared/automation';
import type { AppContext } from '../context.ts';
import { AppError, notFound } from '../errors.ts';
import { addComment, moveCard } from '../board/cards.ts';
import { confirmByStart, SHELL_TOOL, unresolved } from '../runs/external.ts';
import { runService } from '../runs/service.ts';
import { reviewAutomatically } from '../runs/review-rule.ts';
import { noteOwner, owned, ownedCard } from './owner.ts';
import {
  active,
  authority,
  getPolicy,
  guard,
  isOwner,
  scopeError,
  scopeHash,
  setAside,
  standing,
  type Mandate,
} from './store.ts';

const GO_ON =
  'Der Besitzer lässt dich weiterarbeiten. Sieh nach, was schon erledigt ist, behebe, was noch offen ist, wiederhole nichts, was schon nach außen gegangen ist, und schließe die Aufgabe ab.';
export const EDITED =
  'Die Aufgabe wurde geändert, während du daran gearbeitet hast. Gleiche dein Ergebnis mit der neuen Fassung ab und ergänze, was fehlt.';
const SWITCHED_ON =
  'Die Automatik war ausgeschaltet. Sieh nach, was schon erledigt ist, und schließe die Aufgabe ab.';

/** The fields that are the task; labels, priority and dates never change an order. */
const CONTENT = [
  'title',
  'body',
  'acceptance',
  'fields',
  'agent_config',
  'kind',
  'custom_kind',
  'depends_on',
];
const HELD_ROLES: readonly ColumnRole[] = ['waiting', 'blocked', 'backlog', 'custom'];
const START_ROLES: readonly ColumnRole[] = ['ready', 'todo', 'running'];

const now = () => new Date().toISOString();
const busy = () =>
  new AppError(409, 'automation.active', 'Für diese Karte besteht schon ein Auftrag oder Lauf.');
const pluginOpen = () =>
  new AppError(409, 'runs.external_unknown', 'Externe Aktion vor einem neuen Versuch prüfen.');
const pluginPending = (ctx: AppContext, cardId: string) =>
  unresolved(ctx.repos.cardEvents.listByCard(cardId)).some((e) => e.payload.tool !== SHELL_TOOL);

/** Orders these actions reach: plan steps and series keep their own rules. */
export const handled = (m: Mandate) => m.origin !== 'plan' && !m.intent.series;

export function trace(ctx: AppContext, m: Mandate, actor: Actor, action: string) {
  const { version, state, reason, run_id } = m.intent;
  const payload = { version, state, reason, run_id };
  ctx.events.publish({
    type: 'automation.updated',
    project_id: m.project_id,
    data: { card_id: m.card_id },
  });
  ctx.repos.cardEvents.create({
    card_id: m.card_id,
    actor,
    type: 'automation.' + action,
    payload,
  });
  ctx.repos.auditLog.create({
    action: 'automation.' + action,
    actor,
    target: m.card_id,
    details: payload,
  });
}

/** The queued or working runs of a card and of the reviews of its results. */
function openRuns(ctx: AppContext, cardId: string): Run[] {
  const reviews = ctx.repos.cardEvents
    .listByCard(cardId)
    .flatMap((e) => (e.type === 'review_requested' ? [String(e.payload.review_card_id)] : []));
  return [cardId, ...new Set(reviews)].flatMap((id) => runService(ctx).openRun(id) ?? []);
}

export function cancelRuns(ctx: AppContext, cardId: string, actor: Actor) {
  for (const run of openRuns(ctx, cardId)) runService(ctx).cancel(run.id, actor);
}

/** The order binds the card as it is now; its open runs go on. */
function bind(
  ctx: AppContext,
  m: Mandate,
  card: Card,
  intent: AutomationIntent,
  owner = m.owner,
): Mandate {
  const project = ctx.repos.projects.get(card.project_id)!;
  const scope_hash = scopeHash(ctx, card, project);
  for (const op of ctx.repos.automation.spending(m.root_id)) {
    const run = op.run_id ? ctx.repos.runs.get(op.run_id) : undefined;
    if (run && !isFinalStatus(run.status))
      ctx.repos.automation.operations.update(op.id, { fingerprint: scope_hash });
  }
  return ctx.repos.automation.update(m.id, {
    owner,
    scope_hash,
    policy_hash: authority(ctx, project.id),
    intent,
    due: now(),
  })!;
}

/** The order starts again from here: no hold, no left-over wishes. */
function fresh(intent: AutomationIntent, patch: Partial<AutomationIntent>): AutomationIntent {
  const {
    held: _h,
    resume: _r,
    edited: _e,
    changed_by: _c,
    not_before: _n,
    placed: _p,
    ...rest
  } = intent;
  return {
    ...rest,
    version: intent.version + 1,
    since: now(),
    state: 'waiting',
    reason: 'queued',
    next_at: null,
    ...patch,
  };
}

/**
 * The owner answers or decides on a card: that accepts it as it is now, also after somebody else
 * changed it, and takes it up again if it had been put aside.
 */
export function acceptCard(ctx: AppContext, card: Card, actor: Actor) {
  const m = ownedCard(ctx, card);
  if (!m || !active(m.intent) || !isOwner(ctx, actor)) return;
  const changed = guard(ctx, m, card, getPolicy(ctx, card.project_id), true) === 'changed';
  if (!changed && !m.intent.held) return;
  const { held: _h, changed_by: _c, ...intent } = m.intent;
  noteOwner(ctx, card.id, actor, 'accept');
  bind(ctx, m, card, intent, actor);
}

function mandateOf(ctx: AppContext, card: Card): Mandate {
  const m = ctx.repos.automation.byCard(card.id);
  if (!m || !handled(m) || m.intent.state === 'observed') throw scopeError();
  return m;
}

/**
 * "Agent weitermachen lassen": one more run on the same branch and session, also after a success,
 * with counters from zero. What the shell of earlier runs may have done counts as checked.
 */
export function continueOrder(ctx: AppContext, card: Card, actor: Actor, text?: string): Mandate {
  if (!isOwner(ctx, actor)) throw scopeError();
  const m = mandateOf(ctx, card);
  const p = getPolicy(ctx, card.project_id);
  if (p.mode === 'off' || p.mode === 'observe')
    throw new AppError(409, 'automation.off', 'Automatik ist nicht aktiv.');
  if (p.valid_until && Date.parse(p.valid_until) <= Date.now())
    throw new AppError(
      409,
      'automation.expired',
      'Die Automatik dieses Projekts ist abgelaufen. Verlängere sie in den Projekteinstellungen.',
    );
  if (card.pr?.state === 'merged')
    throw new AppError(409, 'automation.merged', 'Der Pull Request ist schon gemergt.');
  const open = runService(ctx).openRun(card.id);
  if (!card.archived && open && setAside(ctx, open)) {
    noteOwner(ctx, card.id, actor, 'continue');
    let next: Mandate;
    if (text) {
      // The prompt of the waiting run is fixed: another one with the owner's words takes its place.
      addComment(ctx, card.id, { body: text, kind: 'comment' }, actor);
      runService(ctx).cancel(open.id, 'system');
      const parent = open.parent_run_id;
      const intent = fresh(m.intent, {
        run_id: parent,
        ...(parent ? { resume: { text: text + '\n\n' + GO_ON, person: true } } : {}),
      });
      next = bind(ctx, m, card, intent, actor);
    } else {
      // Its run still waits: it only has to be let go.
      const { held: _h, changed_by: _c, ...intent } = m.intent;
      next = bind(ctx, m, card, { ...intent, version: intent.version + 1 }, actor);
    }
    trace(ctx, next, actor, 'continue');
    return next;
  }
  if (card.archived || open) throw busy();
  if (pluginPending(ctx, card.id)) throw pluginOpen();
  confirmByStart(ctx, card.id, actor, 'durch Weitermachen bestätigt');
  noteOwner(ctx, card.id, actor, 'continue');
  if (ctx.repos.columns.get(card.column_id)?.role === 'done') {
    const columns = ctx.repos.columns.listByProject(card.project_id);
    const back = columns.find((c) => c.role === 'ready') ?? columns.find((c) => c.role === 'todo');
    // The order is not active while it is moved back.
    ctx.repos.automation.update(m.id, { intent: { ...m.intent, state: 'revoked' } });
    if (back) moveCard(ctx, card.id, { column_id: back.id }, 'system');
  }
  const last = ctx.repos.runs.listByCard(card.id).at(-1);
  const parent = m.intent.parent_id ? ctx.repos.automation.byCard(m.intent.parent_id) : null;
  if (text) addComment(ctx, card.id, { body: text, kind: 'comment' }, actor);
  const intent = fresh(m.intent, {
    run_id: last?.id ?? null,
    // A part of a task that has ended goes on as a task of its own.
    parent_id: parent && active(parent.intent) ? m.intent.parent_id : null,
    ...(last ? { resume: { text: text || GO_ON, person: true } } : {}),
  });
  const next = bind(ctx, m, ctx.repos.cards.get(card.id)!, intent, actor);
  trace(ctx, next, actor, 'continue');
  return next;
}

/**
 * "Erledigt": the owner's word ends the order. A running agent is stopped and an open pull request
 * stays open, both only after the owner confirmed it.
 */
export function completeOrder(
  ctx: AppContext,
  card: Card,
  actor: Actor,
  confirm: boolean,
  move = true,
): Mandate {
  if (!isOwner(ctx, actor)) throw scopeError();
  const m = mandateOf(ctx, card);
  if (pluginPending(ctx, card.id)) throw pluginOpen();
  const running = openRuns(ctx, card.id).length > 0;
  const open_pr = card.pr?.state === 'open';
  if (!confirm && (running || open_pr))
    throw new AppError(
      409,
      'automation.confirm_complete',
      'Bitte bestätigen: Es läuft noch ein Agent oder der Pull Request ist offen.',
      { running, open_pr },
    );
  const done = ctx.repos.columns
    .listByProject(card.project_id)
    .find((c) => c.role === 'done' && c.trigger?.on_enter !== 'start_run');
  if (move && !done)
    throw new AppError(409, 'board.no_done', 'Keine Abschlussspalte ohne Automatik vorhanden.');
  noteOwner(ctx, card.id, actor, 'complete');
  // Ended first, so that nothing that happens now starts anything again.
  ctx.repos.automation.update(m.id, {
    intent: fresh(m.intent, { state: 'done', reason: 'completed' }),
    due: null,
  });
  cancelRuns(ctx, card.id, actor);
  confirmByStart(ctx, card.id, actor, 'durch Erledigt bestätigt');
  const ended = ctx.repos.automation.byCard(card.id)!;
  trace(ctx, ended, actor, 'complete');
  if (move) moveCard(ctx, card.id, { column_id: done!.id }, actor);
  return ended;
}

/** "Agent entscheiden lassen" for the open question of the card. */
export function letDecide(ctx: AppContext, card: Card, actor: Actor) {
  const m = mandateOf(ctx, card);
  const run = m.intent.run_id ? ctx.repos.runs.get(m.intent.run_id) : undefined;
  const question =
    run &&
    ctx.repos.cardComments
      .listByCard(card.id)
      .findLast((c) => c.kind === 'question' && c.author === 'agent:' + run.id);
  if (!run || run.status !== 'needs_input' || !question) throw notFound();
  runService(ctx).answer(run.id, DECIDE_ALONE, actor, { question_id: question.id });
}

/** The owner dragged a card with an order: what the target column means. */
export function ownerMoved(ctx: AppContext, card: Card, role: ColumnRole, actor: Actor) {
  if (!isOwner(ctx, actor)) return;
  const resting = ctx.repos.automation.byCard(card.id);
  if (resting?.intent.reason === 'switched_off') {
    // Remembered for the moment the automation is switched on again.
    const { held: _, ...intent } = resting.intent;
    const held = HELD_ROLES.includes(role);
    ctx.repos.automation.update(resting.id, { intent: held ? { ...intent, held } : intent });
    return;
  }
  const m = ownedCard(ctx, card);
  if (!m || m.intent.state === 'observed') return;
  // Moved to "ready" it is picked up again; at work, its order goes on at once.
  if (m.intent.state === 'done' && role !== 'running') return;
  if (HELD_ROLES.includes(role)) {
    if (!active(m.intent)) return;
    // Put aside. A run at work ends as usual, nothing follows it by itself.
    noteOwner(ctx, card.id, actor, 'hold');
    ctx.repos.automation.update(m.id, {
      intent: { ...m.intent, held: true, version: m.intent.version + 1 },
      due: now(),
    });
    return;
  }
  if (!START_ROLES.includes(role)) return;
  noteOwner(ctx, card.id, actor, 'start');
  if (runService(ctx).openRun(card.id)) {
    if (m.intent.held) {
      const { held: _, ...intent } = m.intent;
      ctx.repos.automation.update(m.id, { intent, due: now() });
    }
    return;
  }
  try {
    continueOrder(ctx, card, actor);
  } catch (error) {
    // The move itself stands; the card shows what is in the way.
    if (!(error instanceof AppError)) throw error;
  }
}

/** A card the owner put aside before it ever had an order is not picked up. */
export function putAside(ctx: AppContext, cardId: string): boolean {
  const last = ctx.repos.cardEvents.placements(cardId).findLast((e) => e.type === 'moved');
  if (!last || !isOwner(ctx, last.actor)) return false;
  const role = ctx.repos.columns.get(String(last.payload.to_column_id))?.role;
  return !!role && HELD_ROLES.includes(role);
}

/** Called inside the change of a card, with the card before and after it. */
export function adoptEdit(
  ctx: AppContext,
  before: Card,
  after: Card,
  fields: string[],
  actor: Actor,
) {
  const m = ownedCard(ctx, before);
  if (!m || !active(m.intent)) return;
  const project = ctx.repos.projects.get(before.project_id)!;
  // An order that no longer matched the card before keeps waiting for the owner.
  if (m.scope_hash !== scopeHash(ctx, before, project)) {
    if (!isOwner(ctx, actor)) return;
  }
  const content = fields.some((f) => CONTENT.includes(f));
  if (content && !isOwner(ctx, actor)) {
    ctx.repos.automation.update(m.id, {
      intent: { ...m.intent, changed_by: actor },
      due: now(),
    });
    return;
  }
  if (!content && m.scope_hash !== scopeHash(ctx, before, project)) return;
  const open = content ? runService(ctx).openRun(before.id) : undefined;
  let intent = content ? { ...m.intent, version: m.intent.version + 1 } : m.intent;
  if (content) {
    // The owner has seen what somebody else changed before.
    if (m.intent.changed_by || m.scope_hash !== scopeHash(ctx, before, project))
      noteOwner(ctx, before.id, actor, 'accept');
    delete intent.changed_by;
  }
  if (open && open.status === 'queued' && !open.parent_run_id) {
    // Nothing has started yet: the first run is made again from the new text.
    intent = { ...intent, run_id: null, state: 'waiting', reason: 'queued' };
    bind(ctx, m, after, intent);
    runService(ctx).cancel(open.id, 'system');
    return;
  }
  if (open) intent = { ...intent, edited: true };
  bind(ctx, m, after, intent);
}

/** Archiving ends the order and stops its agents. */
export function endArchived(ctx: AppContext, card: Card, actor: Actor) {
  const m = ctx.repos.automation.byCard(card.id);
  if (!m || !handled(m) || !active(m.intent)) return;
  const next = ctx.repos.automation.update(m.id, {
    intent: fresh(m.intent, { state: 'revoked', reason: 'revoked' }),
    due: null,
  })!;
  cancelRuns(ctx, card.id, actor);
  trace(ctx, next, actor, 'revoke');
}

/** Switched off: orders rest, nothing new starts, and the cards are free to use. */
export function switchOff(ctx: AppContext, projectId: string, old: AutomationPolicy) {
  for (const m of ctx.repos.automation.inProject(projectId)) {
    if (!active(m.intent) || !owned(m, old)) continue;
    const next = ctx.repos.automation.update(m.id, {
      intent: {
        ...m.intent,
        version: m.intent.version + 1,
        state: 'revoked',
        reason: 'switched_off',
        next_at: null,
      },
      due: null,
    })!;
    for (const run of openRuns(ctx, m.card_id))
      if (run.status === 'queued') runService(ctx).cancel(run.id, 'system');
    trace(ctx, next, 'system', 'status');
  }
}

/** Switched on again: the resting orders take their cards as they are now and go on. */
export function switchOn(ctx: AppContext, projectId: string, policy: AutomationPolicy) {
  if (!standing(policy)) return;
  const by = ctx.repos.automation.policies.get(projectId)?.activated_by;
  for (const m of ctx.repos.automation.inProject(projectId)) {
    // Whoever switches it on answers for orders of somebody who is no owner any more.
    const owner = isOwner(ctx, m.owner) ? m.owner : by;
    if (m.intent.reason !== 'switched_off' || !owner || !isOwner(ctx, owner)) continue;
    const card = ctx.repos.cards.get(m.card_id);
    if (!card || card.archived) continue;
    if (ctx.repos.columns.get(card.column_id)?.role === 'done') {
      ctx.repos.automation.update(m.id, {
        intent: fresh(m.intent, { state: 'done', reason: 'completed' }),
      });
      continue;
    }
    // Whatever was started by hand in the meantime counts.
    const run = ctx.repos.runs.listByCard(card.id).at(-1);
    const byHand = !!run && run.id !== m.intent.run_id;
    // A run that was still queued when the automation was switched off starts again.
    const unstarted = run?.status === 'cancelled' && !run.started_at;
    const intent = fresh(m.intent, {
      run_id: run?.id ?? null,
      ...(m.intent.held ? { held: true } : {}),
      ...(unstarted && !run.parent_run_id ? { run_id: null } : {}),
      ...(unstarted && run.parent_run_id ? { resume: { text: SWITCHED_ON } } : {}),
    });
    const next = bind(ctx, m, card, intent, owner);
    trace(ctx, next, 'system', 'status');
    if (byHand && run.status === 'succeeded') reviewAutomatically(ctx, runService(ctx), card, run);
  }
}
