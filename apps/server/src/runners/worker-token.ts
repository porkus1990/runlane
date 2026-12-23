/**
 * One-time worker tokens (HW-1). A worker token is an ordinary `api_tokens` row (scopes `runner`
 * and `worker`, bound to a project, short expiry), so no table changes: a token bound to exactly
 * one run carries the run id in its name (`worker:<run id>`), a project token is just `worker`.
 * It becomes unusable with the first `finished` of its run (expiry is set to that moment) or when
 * it expires, whichever comes first. The expiry is checked when connecting and for new
 * assignments, not while a run is already going (see `RunnerHub`).
 */
import type { ApiToken } from '@runlane/shared';
import type { AppContext } from '../context.ts';
import { hashToken, randomToken } from '../auth/tokens.ts';

export const WORKER_SCOPE = 'worker';
/** Label a worker runner sends in `hello`: such a connection needs a worker token. */
export const WORKER_LABEL = 'worker';
const NAME = 'worker';
const RUN_PREFIX = 'worker:';
/** Grace added to a run's `max_runtime_min` when capping the token lifetime. */
const RUNTIME_BUFFER_MIN = 5;

export const isWorkerToken = (token: Pick<ApiToken, 'scopes'>): boolean =>
  token.scopes.includes(WORKER_SCOPE);

/** The one run a worker token is bound to, or `null` for a project-wide worker token. */
export function workerRunId(token: Pick<ApiToken, 'name' | 'scopes'>): string | null {
  return isWorkerToken(token) && token.name.startsWith(RUN_PREFIX)
    ? token.name.slice(RUN_PREFIX.length)
    : null;
}

export interface WorkerTokenRequest {
  projectId: string;
  /** Run the token is bound to; it may only be assigned this run. */
  runId: string | null;
  /** Longest runtime of that run in minutes; caps the lifetime of the token. */
  maxRuntimeMin: number | null;
}

export function workerTokenTtlMinutes(configured: number, maxRuntimeMin: number | null): number {
  return maxRuntimeMin === null
    ? configured
    : Math.min(configured, Math.max(1, maxRuntimeMin) + RUNTIME_BUFFER_MIN);
}

/** Creates the token; the clear text is returned here and never stored. */
export function issueWorkerToken(
  ctx: AppContext,
  request: WorkerTokenRequest,
  now = new Date(),
): { token: ApiToken; secret: string } {
  const secret = randomToken('rlw_');
  const minutes = workerTokenTtlMinutes(ctx.config.workerTokenTtlMinutes, request.maxRuntimeMin);
  const token = ctx.repos.apiTokens.create({
    project_id: request.projectId,
    name: request.runId ? RUN_PREFIX + request.runId : NAME,
    hash: hashToken(secret),
    scopes: ['runner', WORKER_SCOPE],
    expires_at: new Date(now.getTime() + minutes * 60_000).toISOString(),
  });
  return { token, secret };
}

/** Ends the token with the first `finished`: it stays in the table (audit) but is expired. */
export function consumeWorkerToken(ctx: AppContext, tokenId: string, now = new Date()): void {
  const token = ctx.repos.apiTokens.get(tokenId);
  if (!token || !isWorkerToken(token)) return;
  const at = now.toISOString();
  if (token.expires_at !== null && token.expires_at <= at) return;
  ctx.repos.apiTokens.update(tokenId, { expires_at: at });
}
