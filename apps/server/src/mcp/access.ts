/**
 * Run tokens: what an agent uses to talk to the Runlane MCP server. A token belongs to one run.
 * Only its hash is stored, in the payload of the run's `run` job, so it stops working as soon as
 * the run ends or waits for an answer (the job is deleted then), survives a server restart and
 * needs no schema change.
 */
import type { Run } from '@runlane/shared';
import { isFinalStatus } from '@runlane/shared';
import { hashToken, randomToken, safeEqual } from '../auth/tokens.ts';
import type { AppContext } from '../context.ts';
import { executionCurrent } from '../runners/execution.ts';

const PREFIX = 'rlr_';
/** Prefix of tokens issued before the rename; only the hash is stored, so they stay valid (HR-2). */
const LEGACY_PREFIX = 'wbr_';
/** On top of the run's maximum runtime, for setup and shutdown. */
const GRACE_MIN = 15;

export function issueRunToken(ctx: AppContext, runId: string, maxRuntimeMin: number): string {
  const job = ctx.repos.jobs.findByRun(runId);
  if (!job) throw new Error(`Run ${runId} has no job`);
  const token = randomToken(`${PREFIX}${runId}.`);
  ctx.redactor.addSecret(token);
  const expires_at = new Date(Date.now() + (maxRuntimeMin + GRACE_MIN) * 60_000).toISOString();
  ctx.repos.jobs.update(job.id, {
    payload: { ...job.payload, token_hash: hashToken(token), token_expires_at: expires_at },
  });
  return token;
}

/** The run of a valid token, `null` otherwise. */
export function runOfToken(ctx: AppContext, token: string, now = Date.now()): Run | null {
  const prefix = [PREFIX, LEGACY_PREFIX].find((candidate) => token.startsWith(candidate));
  if (!prefix) return null;
  const runId = token.slice(prefix.length).split('.', 1)[0]!;
  const run = ctx.repos.runs.get(runId);
  if (!run || run.status === 'queued' || isFinalStatus(run.status)) return null;
  const payload = ctx.repos.jobs.findByRun(runId)?.payload;
  const hash = payload?.token_hash;
  const expires = payload?.token_expires_at;
  if (typeof hash !== 'string' || typeof expires !== 'string') return null;
  if (Date.parse(expires) < now || !safeEqual(hash, hashToken(token))) return null;
  if (!executionCurrent(ctx, run)) return null;
  return run;
}
