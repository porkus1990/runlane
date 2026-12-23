/**
 * Drops what the server keeps in memory for a run once the run no longer works: its gateway with
 * the resolved plugin secrets and its run tokens. Listens to run events, so the run service needs
 * no hook. A run that continues gets a new gateway on the next call.
 */
import { isFinalStatus, type Run, type ServerEvent } from '@runlane/shared';
import type { AppContext } from '../context.ts';
import { pluginHost } from '../plugins/host.ts';
import { forgetRunTokens } from './access.ts';

/** States in which an agent holds no valid token. */
const idle = (status: Run['status']) =>
  isFinalStatus(status) || ['queued', 'needs_input', 'awaiting_approval'].includes(status);

export function releaseEndedRuns(ctx: AppContext, drop: (runId: string) => void): () => void {
  return ctx.events.subscribe({
    close: () => {},
    send: (event: ServerEvent) => {
      if (event.type !== 'run.updated') return;
      const { run } = event.data as { run?: Run };
      if (!run || !idle(run.status)) return;
      drop(run.id);
      pluginHost(ctx).close(run.id);
      forgetRunTokens(ctx, run.id);
    },
  });
}
