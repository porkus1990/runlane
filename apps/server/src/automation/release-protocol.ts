import { z } from 'zod';
import { idSchema } from '@runlane/shared';

const commit = z.string().regex(/^[a-f0-9]{40}$/);
const instant = z.iso.datetime();
export const sample = z.strictObject({
  revision: commit,
  artifact: z.string().regex(/^[a-f0-9]{64}$/),
  previous: commit,
  deployed_at: instant,
  observed_until: instant,
  smoke_passed: z.boolean(),
  requests: z.number().int().positive(),
  errors: z.number().int().nonnegative(),
  baseline_rate: z.number().min(0).max(1),
});
export const releaseReceipt = z.strictObject({
  project: idSchema,
  repository: idSchema,
  card: idSchema,
  run: idSchema,
  policy_version: z.number().int().positive(),
  branch: z.string().min(1).max(200),
  staging: sample,
  production: sample,
  production_authorized_at: instant,
  migration: z.enum(['none', 'reversible', 'irreversible', 'unknown']),
  rollback_authorized: z.boolean(),
  regression: z.strictObject({ revision: commit, observed_at: instant }).optional(),
});
export type ReleaseReceipt = z.infer<typeof releaseReceipt>;

const WINDOW = 15 * 60_000;

export const invalid = (s: ReleaseReceipt['production']) =>
  s.errors > s.requests || Date.parse(s.observed_until) - Date.parse(s.deployed_at) < WINDOW;
export const unhealthy = (s: ReleaseReceipt['production']) =>
  !s.smoke_passed || s.errors / s.requests > Math.min(0.01, s.baseline_rate + 0.005);

export function releaseDecision(receipt: ReleaseReceipt, merged: string, now = Date.now()) {
  const { staging: s, production: p, regression: r } = receipt;
  if (
    s.revision !== merged ||
    p.revision !== merged ||
    s.artifact !== p.artifact ||
    invalid(s) ||
    invalid(p) ||
    p.previous === merged ||
    Date.parse(s.observed_until) > Date.parse(receipt.production_authorized_at) ||
    Date.parse(receipt.production_authorized_at) > Date.parse(p.deployed_at) ||
    Date.parse(p.observed_until) > now ||
    now - Date.parse(p.observed_until) > 24 * 60 * 60_000
  )
    return 'release_missing';
  if (unhealthy(s)) return 'release_unhealthy';
  const regressed =
    r &&
    r.revision === merged &&
    Date.parse(r.observed_at) >= Date.parse(p.deployed_at) &&
    Date.parse(r.observed_at) <= Date.parse(p.observed_until);
  if (unhealthy(p) || regressed)
    return receipt.rollback_authorized &&
      (receipt.migration === 'none' || receipt.migration === 'reversible')
      ? 'offer_rollback'
      : 'release_unhealthy';
  return 'released';
}

export const identity = releaseReceipt.pick({
  project: true,
  repository: true,
  card: true,
  run: true,
  policy_version: true,
  branch: true,
  migration: true,
});
export const grant = identity.extend({
  stage: z.enum(['staging', 'production']),
  revision: commit,
  artifact: sample.shape.artifact,
  previous: commit,
  authorized_at: instant,
  expires_at: instant,
  staging: sample.optional(),
});
export type Grant = z.infer<typeof grant>;

export function scope(data: z.infer<typeof identity>) {
  const { project, repository, card, run, policy_version, branch, migration } = data;
  return { project, repository, card, run, policy_version, branch, migration };
}

export const rollback = grant.omit({ staging: true }).extend({ stage: z.literal('rollback') });
export type Approval = Grant | z.infer<typeof rollback>;
export const task = grant.omit({ staging: true }).extend({
  stage: z.enum(['staging', 'production', 'rollback']),
  operation: z.string().regex(/^release:[0-9A-HJKMNP-TV-Z]{26}:(staging|production|rollback)$/),
});
export type Task = z.infer<typeof task>;

export function requestFor(a: Approval | Task): Task {
  return {
    operation: 'release:' + a.run + ':' + a.stage,
    ...scope(a),
    stage: a.stage,
    revision: a.revision,
    artifact: a.artifact,
    previous: a.previous,
    authorized_at: a.authorized_at,
    expires_at: a.expires_at,
  };
}

export function validGrant(a: Approval | Task, now = Date.now()) {
  const from = Date.parse(a.authorized_at),
    until = Date.parse(a.expires_at);
  return a.previous !== a.revision && from <= now && now < until && until - from <= 12 * 3600_000;
}

export const workerReply = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('prepared'), ticket: z.uuid() }),
  z.strictObject({ state: z.literal('observed'), observation: sample }),
  z.strictObject({ state: z.literal('pending') }),
]);
export type WorkerReply = z.infer<typeof workerReply>;
