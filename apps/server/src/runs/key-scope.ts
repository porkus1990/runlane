import type { AppContext } from '../context.ts';
import type { Runner } from '@runlane/shared';

/**
 * Reach of a connection's secret (HW-3). `config.use_for_runs` of a connection:
 * - absent: the built-in default of the kind of secret (see `defaultAllow`);
 * - `all`: every runner, a deliberate choice of the owner (shown in the diagnostics);
 * - `none`: no run;
 * - `projects`: only the projects in `config.run_projects`, and only runners that are the server
 *   itself or are bound to that very project (a one-time worker is bound as well).
 */
export type KeyScope =
  { mode: 'default' | 'all' | 'none' } | { mode: 'projects'; projects: string[] };

export const MAX_SCOPE_PROJECTS = 100;

export function readKeyScope(config: Record<string, unknown>): KeyScope {
  const use = config['use_for_runs'];
  if (use === 'all' || use === 'none') return { mode: use };
  if (use === 'projects') {
    const list = config['run_projects'];
    const projects = Array.isArray(list)
      ? list.filter((id): id is string => typeof id === 'string')
      : [];
    return { mode: 'projects', projects };
  }
  return { mode: 'default' };
}

/** Who asks for a secret: the kind of the runner, its token's project binding and the run's project. */
export interface KeyCaller {
  runnerKind: Runner['kind'];
  tokenProjectId: string | null;
  projectId: string;
}

/** `defaultAllow` is the behaviour without a setting; it stays as it was before HW-3. */
export function mayRelease(
  scope: KeyScope,
  caller: KeyCaller,
  defaultAllow: (kind: Runner['kind']) => boolean,
): boolean {
  switch (scope.mode) {
    case 'all':
      return true;
    case 'none':
      return false;
    case 'default':
      return defaultAllow(caller.runnerKind);
    case 'projects':
      if (!scope.projects.includes(caller.projectId)) return false;
      if (caller.runnerKind === 'embedded') return true;
      // A runner without a project binding (a permanent, global one) never gets it.
      return caller.runnerKind === 'remote' && caller.tokenProjectId === caller.projectId;
  }
}

/** Audit entry `run.secret_released` (no value), at most once per run and connection. */
export function recordRelease(
  ctx: AppContext,
  actor: string,
  runId: string,
  connectionId: string,
  runnerId: string,
): void {
  const seen = ctx.repos.auditLog
    .search({ actor, action: 'run.secret_released', limit: 100 })
    .some((entry) => entry.target === runId && entry.details['connection_id'] === connectionId);
  if (seen) return;
  ctx.repos.auditLog.create({
    actor,
    action: 'run.secret_released',
    target: runId,
    details: { connection_id: connectionId, runner_id: runnerId },
  });
}
