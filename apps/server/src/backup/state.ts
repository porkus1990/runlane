/** Outcome of the latest automatic backup, for diagnostics and metrics (HD-3). Kept in memory. */
import type { AppContext } from '../context.ts';

export interface BackupHealth {
  /** The last automatic backup attempt failed (cleared by the next success). */
  failed: boolean;
  /** The last post-backup hook failed or timed out. */
  hookFailed: boolean;
}

const states = new WeakMap<AppContext, BackupHealth>();

export function backupHealth(ctx: AppContext): BackupHealth {
  let state = states.get(ctx);
  if (!state) {
    state = { failed: false, hookFailed: false };
    states.set(ctx, state);
  }
  return state;
}
