import { isFinalStatus, type Actor, type CardEvent } from '@runlane/shared';
import type { AppContext } from '../context.ts';
import { AppError } from '../errors.ts';
import { runnerHub } from '../runners/hub.ts';

/** The start event's id identifies the operation, including after a server restart.
 * A transport failure cannot tell us whether the provider accepted a write. */
export function unresolved(events: CardEvent[]) {
  const pending = new Map<string, CardEvent>();
  for (const event of events) {
    if (event.type === 'external_started') pending.set(event.id, event);
    if (event.type === 'external_confirmed' || event.type === 'external_resolved')
      pending.delete(String(event.payload.operation_id));
  }
  return [...pending.values()];
}
const needsReview = () =>
  new AppError(409, 'runs.external_unknown', 'Externe Aktion vor einem neuen Versuch prüfen.');

/** What a run of an agent with a shell may have done; plugin calls carry the name of their tool. */
export const SHELL_TOOL = 'runner.shell-or-git';

/** A signed-in owner decides about open actions; members, tokens and the system do not. */
const isOwner = (ctx: AppContext, actor: Actor) =>
  actor.startsWith('user:') && ctx.repos.users.get(actor.slice('user:'.length))?.role === 'owner';

/**
 * The owner starts the card again by hand: that is the decision about what earlier runs may have left behind. Nothing
 * is released for a repeat; a run its runner still holds is only settled once that runner reports the end of it.
 */
export function confirmByStart(
  ctx: AppContext,
  cardId: string,
  actor: Actor,
  reason = 'durch neuen Start bestätigt',
): void {
  if (!isOwner(ctx, actor)) return;
  for (const event of unresolved(ctx.repos.cardEvents.listByCard(cardId))) {
    if (event.payload.tool !== SHELL_TOOL) continue;
    const runId = String(event.payload.run_id);
    if (runnerHub(ctx).hasAssignedRun(runId))
      preconfirmExternal(ctx, cardId, runId, event.id, actor);
    else recordResolution(ctx, cardId, runId, event.id, true, reason, actor);
  }
}

export function ensureReconciled(
  ctx: AppContext,
  cardId: string,
  stoppingRunId?: string,
  startedBy?: Actor,
) {
  const owner = startedBy !== undefined && isOwner(ctx, startedBy);
  const pending = unresolved(ctx.repos.cardEvents.listByCard(cardId));
  if (
    pending.some(
      (event) =>
        !(owner && event.payload.tool === SHELL_TOOL) &&
        (event.payload.awaiting_receipt !== true || event.payload.run_id !== stoppingRunId),
    )
  ) {
    throw needsReview();
  }
}

/** Synchronous reservation on the server before passing control to a plugin.
 * Distinct calls may run concurrently. Never persist arguments, responses or credentials. */
export function reserveExternal(ctx: AppContext, runId: string, tool: string, fingerprint: string) {
  const run = ctx.repos.runs.get(runId);
  if (!run || isFinalStatus(run.status)) throw needsReview();
  const events = ctx.repos.cardEvents.listByCard(run.card_id);
  const chain = new Set([run.id]);
  let parent = run.parent_run_id;
  while (parent && !chain.has(parent)) {
    chain.add(parent);
    parent = ctx.repos.runs.get(parent)?.parent_run_id ?? null;
  }
  const released = new Set(
    events
      .filter((e) => e.type === 'external_resolved' && e.payload.performed === false)
      .map((e) => e.payload.operation_id),
  );
  const duplicate = events.some(
    (e) =>
      e.type === 'external_started' &&
      e.payload.fingerprint === fingerprint &&
      chain.has(String(e.payload.run_id)) &&
      !released.has(e.id),
  );
  if (
    duplicate ||
    unresolved(events).some(
      (e) =>
        e.payload.fingerprint === fingerprint || (tool === 'gmail.send' && e.payload.tool === tool),
    )
  )
    throw needsReview();
  const started = ctx.repos.cardEvents.create({
    card_id: run.card_id,
    actor: 'agent:' + run.id,
    type: 'external_started',
    payload: { run_id: run.id, tool: ctx.redactor.redact(tool), fingerprint },
  });
  return () => {
    if (!unresolved(ctx.repos.cardEvents.listByCard(run.card_id)).some((e) => e.id === started.id))
      return;
    ctx.repos.cardEvents.create({
      card_id: run.card_id,
      type: 'external_confirmed',
      actor: 'agent:' + run.id,
      payload: { run_id: run.id, operation_id: started.id },
    });
  };
}

/** A person's answer about one open operation, on the card and in the audit log. */
function recordResolution(
  ctx: AppContext,
  cardId: string,
  runId: string,
  operationId: string,
  performed: boolean,
  reason: string,
  actor: Actor,
): void {
  const payload = {
    run_id: runId,
    operation_id: operationId,
    performed,
    reason: ctx.redactor.redact(reason),
  };
  ctx.repos.cardEvents.create({ card_id: cardId, type: 'external_resolved', actor, payload });
  ctx.repos.auditLog.create({
    action: 'external.resolved',
    target: cardId,
    actor,
    details: payload,
  });
}

/**
 * Whether an operation of the card waits for the owner to check it: open, and no runner that
 * could still report about its run holds it.
 */
export function needsOwnerCheck(ctx: AppContext, cardId: string): boolean {
  return unresolved(ctx.repos.cardEvents.listByCard(cardId)).some(
    (event) => !runnerHub(ctx).hasAssignedRun(String(event.payload.run_id)),
  );
}

/**
 * "The owner stops the run and continues it" (`messages.ts`): the owner accepts beforehand that
 * the interrupted shell may have had its effect. Kept as a card event, so it survives a restart;
 * it only counts once the runner reports that the agent has ended.
 */
const PRECONFIRMED = 'external_preconfirmed';

export function preconfirmExternal(
  ctx: AppContext,
  cardId: string,
  runId: string,
  operationId: string,
  actor: Actor,
): void {
  ctx.repos.cardEvents.create({
    card_id: cardId,
    type: PRECONFIRMED,
    actor,
    payload: { run_id: runId, operation_id: operationId },
  });
}

/** The runner reported the end of `runId`: resolves exactly what the owner confirmed for it. */
export function settlePreconfirmed(ctx: AppContext, cardId: string, runId: string): void {
  const events = ctx.repos.cardEvents.listByCard(cardId);
  const open = new Set(unresolved(events).map((e) => e.id));
  const confirmed = events.filter(
    (e) =>
      e.type === PRECONFIRMED &&
      e.payload.run_id === runId &&
      open.has(String(e.payload.operation_id)),
  );
  if (!confirmed.length) return;
  ctx.db.transaction(
    () => {
      // Recorded as performed, the careful answer: nothing is released for a repeat.
      for (const event of confirmed)
        recordResolution(
          ctx,
          cardId,
          runId,
          String(event.payload.operation_id),
          true,
          'beim Umsteuern bestätigt',
          event.actor,
        );
    },
    { behavior: 'immediate' },
  );
  ctx.events.publish({
    type: 'card.updated',
    project_id: ctx.repos.cards.get(cardId)!.project_id,
    data: { card_id: cardId },
  });
  ctx.events.defer(() => setImmediate(() => runnerHub(ctx).wake()));
}

export function resolveExternal(
  ctx: AppContext,
  cardId: string,
  operationId: string,
  performed: boolean,
  reason: string,
  actor: Actor,
) {
  ctx.db.transaction(
    () => {
      const event = unresolved(ctx.repos.cardEvents.listByCard(cardId)).find(
        (e) => e.id === operationId,
      );
      const run = event && ctx.repos.runs.get(String(event.payload.run_id));
      if (
        !run ||
        run.card_id !== cardId ||
        !isFinalStatus(run.status) ||
        runnerHub(ctx).hasAssignedRun(run.id)
      )
        throw needsReview();
      if (event.payload.tool === 'gmail.send' && !performed) throw needsReview();
      recordResolution(ctx, cardId, run.id, operationId, performed, reason, actor);
    },
    { behavior: 'immediate' },
  );
  ctx.events.publish({
    type: 'card.updated',
    project_id: ctx.repos.cards.get(cardId)!.project_id,
    data: { card_id: cardId },
  });
  runnerHub(ctx).wake();
}
