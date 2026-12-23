/** Whether a run may have had an effect outside this server. */
import type { AppContext } from '../context.ts';
import { isParked } from './state.ts';
import { unresolved } from './external.ts';
import { type Run } from '@runlane/shared';
import { approvalsOfChain } from '../approvals/store.ts';
import { lossFingerprint } from './lost.ts';

/** Preserve a pending stop across server restarts and runner disconnects. */
export function trackRunnerStop(ctx: AppContext, run: Run): void {
  if (run.executor !== 'fake' && run.runner_id && !isParked(ctx, run)) {
    recordRunnerEffects(ctx, run, true);
  }
}

export function recordRunnerEffects(ctx: AppContext, run: Run, awaitingReceipt = false): void {
  ctx.repos.cardEvents.create({
    card_id: run.card_id,
    actor: 'system',
    type: 'external_started',
    payload: {
      run_id: run.id,
      tool: 'runner.shell-or-git',
      fingerprint: lossFingerprint(run.id),
      ...(awaitingReceipt && { awaiting_receipt: true }),
    },
  });
}

/**
 * Whether a run that ends without a final receipt may have had an effect outside this server.
 * Git pushes, setup scripts and shell actions do not pass through the plugin gateway; only the
 * built-in synthetic executor is known to have no provider side effects. Records the marker that
 * asks for reconciliation.
 */
export function markUncertain(ctx: AppContext, run: Run): boolean {
  const hold = ctx.repos.costs.hold(run.id);
  const uncertain =
    run.executor !== 'fake' || hold?.state === 'issued' || hold?.state === 'uncertain';
  if (
    uncertain &&
    !ctx.repos.cardEvents
      .listByCard(run.card_id)
      .some(
        (event) =>
          event.type === 'external_started' &&
          event.payload.run_id === run.id &&
          event.payload.tool === 'runner.shell-or-git',
      )
  ) {
    recordRunnerEffects(ctx, run);
  }
  return uncertain;
}

/**
 * Whether an automatic restart is safe: never when an external service may have been changed.
 * Also covers older runners that consumed an approval without sending a receipt.
 */
export function replayable(ctx: AppContext, run: Run): boolean {
  const history = ctx.repos.cardEvents.listByCard(run.card_id);
  return (
    unresolved(history).length === 0 &&
    !history.some((e) => e.type === 'external_started' && e.payload.run_id === run.id) &&
    !approvalsOfChain(ctx, run).some((a) => a.request.used_at)
  );
}
