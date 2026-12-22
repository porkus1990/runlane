import { isFinalStatus, type Actor, type CardEvent } from '@werkbank/shared';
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

export function ensureReconciled(ctx: AppContext, cardId: string, stoppingRunId?: string) {
  const pending = unresolved(ctx.repos.cardEvents.listByCard(cardId));
  if (
    pending.some(
      (event) => event.payload.awaiting_receipt !== true || event.payload.run_id !== stoppingRunId,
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
      const payload = {
        run_id: run.id,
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
