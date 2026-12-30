/** Operator-controlled receipts. No card field, webhook or agent may supply deployment commands,
 * thresholds or URLs. A release goal never grants permission to deploy or roll back. */
import { privateDir, publishOnce, readPrivate } from './release-io.ts';
import { z } from 'zod';
import { idSchema, type Card, type Run } from '@runlane/shared';
import type { AutomationPolicy } from '@runlane/shared/automation';
import { storeCard } from '../board/cards.ts';
import { apiCard } from '../board/common.ts';
import { atomically } from '../runs/transitions.ts';
import { followUps } from '../runs/follow-ups.ts';
import { evaluateQuality } from './quality.ts';
import type { AppContext } from '../context.ts';
import { evidenceFor, type Evidence } from './quality-evidence.ts';
import { getPolicy, guard, hash, isManaged } from './store.ts';

const commit = z.string().regex(/^[a-f0-9]{40}$/);
const instant = z.iso.datetime();
const sample = z.strictObject({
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
const RELEASE_EVENT = 'automation.release_checked';
const invalid = (s: ReleaseReceipt['production']) =>
  s.errors > s.requests || Date.parse(s.observed_until) - Date.parse(s.deployed_at) < WINDOW;
const unhealthy = (s: ReleaseReceipt['production']) =>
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

function recordRelease(
  ctx: AppContext,
  card: Card,
  run: Run,
  policy: AutomationPolicy,
  proof: Evidence,
  receipt: ReleaseReceipt,
) {
  if (
    policy.goal !== 'release' ||
    !proof.mergedSha ||
    receipt.project !== card.project_id ||
    receipt.repository !== proof.repo_id ||
    receipt.run !== run.id ||
    receipt.card !== card.id ||
    receipt.branch !== proof.base ||
    receipt.policy_version !== policy.version ||
    !run.finished_at ||
    Date.parse(receipt.staging.deployed_at) < Date.parse(run.finished_at)
  )
    return;
  const verdict = releaseDecision(receipt, proof.mergedSha);
  if (verdict === 'release_missing') return;
  const now = receipt.production.observed_until;
  const last = ctx.repos.cardEvents
    .listByCard(card.id)
    .findLast((e) => e.type === RELEASE_EVENT && e.payload.run_id === run.id);
  if (last && Date.parse(String(last.payload.observed_until)) >= Date.parse(now)) return;
  const project = ctx.repos.projects.get(card.project_id);
  if (!project || project.archived) return;
  const payload = {
    run_id: run.id,
    version: policy.version,
    verdict,
    merged: proof.mergedSha,
    previous: receipt.production.previous,
    artifact: receipt.production.artifact,
    observed_until: now,
  };
  atomically(ctx, () => {
    ctx.repos.cardEvents.create({
      card_id: card.id,
      type: RELEASE_EVENT,
      actor: 'system',
      payload,
    });
    ctx.repos.auditLog.create({
      action: RELEASE_EVENT,
      actor: 'system',
      target: card.id,
      details: payload,
    });
    for (const stage of ['staging', 'production'] as const) {
      const op = ctx.repos.automation.operation(key(run.id, stage));
      if (op) ctx.repos.automation.operations.update(op.id, { state: 'confirmed' });
    }
    if (verdict === 'released') return;
    const ref = 'automation.release.' + run.id;
    const columns = ctx.repos.columns
      .listByProject(project.id)
      .filter((c) => c.role !== 'done' && c.trigger?.on_enter !== 'start_run');
    const column = columns.find((c) => c.role === 'waiting') ?? columns[0];
    if (
      !column ||
      ctx.repos.cards.listByProject(project.id).some((c) => c.external_ref?.id === ref)
    )
      return;
    const incident = storeCard(
      ctx.repos,
      project,
      {
        column_id: column.id,
        kind: 'research',
        priority: 'hoch',
        title: 'Release prüfen / Check release · ' + proof.mergedSha!.slice(0, 12),
        body:
          verdict === 'offer_rollback'
            ? 'Freigegebenen Rückweg prüfen / Check approved rollback to ' +
              receipt.production.previous
            : 'Keine automatische Rücknahme. Ursache prüfen. / No automatic rollback. Investigate.',
      },
      'system',
      { provider: 'runlane', type: 'release_incident', id: ref, card_id: card.id },
    );
    ctx.events.publish({
      type: 'card.created',
      project_id: project.id,
      data: { card: apiCard(project, incident), actor: 'system' },
    });
  });
}

export function releaseStatus(
  ctx: AppContext,
  card: Card,
  run: Run,
  policy: AutomationPolicy,
  proof: Evidence,
) {
  const record = ctx.repos.cardEvents
    .listByCard(card.id)
    .findLast(
      (e) =>
        e.type === RELEASE_EVENT &&
        e.actor === 'system' &&
        e.payload.run_id === run.id &&
        e.payload.version === policy.version &&
        e.payload.merged === proof.mergedSha,
    );
  if (!record) return 'release_missing';
  if (record.payload.verdict !== 'released') return 'release_unhealthy';
  const age = Date.now() - Date.parse(String(record.payload.observed_until));
  return age >= 0 && age < 86_400_000 ? 'released' : 'release_missing';
}
const identity = releaseReceipt.pick({
  project: true,
  repository: true,
  card: true,
  run: true,
  policy_version: true,
  branch: true,
  migration: true,
});
const grant = identity.extend({
  stage: z.enum(['staging', 'production']),
  revision: commit,
  artifact: sample.shape.artifact,
  previous: commit,
  authorized_at: instant,
  expires_at: instant,
  staging: sample.optional(),
});
type Grant = z.infer<typeof grant>;

export function releaseBlocked(ctx: AppContext, project: string) {
  // An incident can be archived or the board may not have a safe incident column.
  // Independently of the visible incident, require evidence of recovery.
  for (const m of ctx.repos.automation.inProject(project)) {
    if (m.intent.goal !== 'release') continue;
    const last = ctx.repos.cardEvents
      .listByCard(m.card_id)
      .findLast((e) => e.actor === 'system' && e.type === RELEASE_EVENT);
    if (last && last.payload.verdict !== 'released') return true;
  }
  return ctx.repos.cards
    .listByProject(project)
    .some(
      (c) =>
        c.external_ref?.provider === 'runlane' &&
        c.external_ref.type === 'release_incident' &&
        ctx.repos.columns.get(c.column_id)?.role !== 'done',
    );
}

const key = (id: string, stage: Grant['stage']) => 'release:' + id + ':' + stage;
const fingerprint = (
  data: z.infer<typeof identity>,
  stage: Grant['stage'],
  target: Pick<Grant, 'revision' | 'artifact' | 'previous'>,
) => hash([data, stage, target.revision, target.artifact, target.previous]);

function scope(data: z.infer<typeof identity>) {
  const { project, repository, card, run, policy_version, branch, migration } = data;
  return { project, repository, card, run, policy_version, branch, migration };
}

function consistent(ctx: AppContext, doc: ReleaseReceipt) {
  return (['staging', 'production'] as const).every((stage) => {
    const op = ctx.repos.automation.operation(key(doc.run, stage));
    return (
      !op ||
      (op.fingerprint === fingerprint(scope(doc), stage, doc[stage]) &&
        Date.parse(doc[stage].deployed_at) >= Date.parse(op.created_at))
    );
  });
}

function permit(ctx: AppContext, g: Grant, run: Run) {
  const now = Date.now(),
    authorized = Date.parse(g.authorized_at),
    expires = Date.parse(g.expires_at);
  if (
    !run.finished_at ||
    authorized < Date.parse(run.finished_at) ||
    authorized > now ||
    expires <= now ||
    expires - authorized > 12 * 3600_000 ||
    g.revision === g.previous
  )
    return false;
  if (g.stage === 'staging') return !g.staging;
  const s = g.staging;
  const op = ctx.repos.automation.operation(key(g.run, 'staging'));
  return (
    !!s &&
    !!op &&
    op.fingerprint === fingerprint(scope(g), 'staging', s) &&
    Date.parse(s.deployed_at) >= Date.parse(op.created_at) &&
    s.revision === g.revision &&
    s.artifact === g.artifact &&
    !invalid(s) &&
    !unhealthy(s) &&
    Date.parse(s.observed_until) <= authorized &&
    now - Date.parse(s.observed_until) <= 24 * 3600_000
  );
}

/** Called after commit, never from preview. No implicit grant comes from an automation policy.
 * A receipt can document independent manual delivery even on hosts without a request adapter. */
export async function processRelease(
  ctx: AppContext,
  card: Card,
  run: Run,
  policy: AutomationPolicy,
) {
  const { releaseEvidenceDir: dir, releaseRequestDir: out, dataDir } = ctx.config;
  if (
    !dir ||
    policy.goal !== 'release' ||
    policy.mode !== 'auto' ||
    !idSchema.safeParse(run.id).success
  )
    return;
  const live = () => {
    const current = ctx.repos.cards.get(card.id);
    const m = ctx.repos.automation.byCard(card.id);
    const p = getPolicy(ctx, card.project_id);
    const fresh = ctx.repos.runs.get(run.id);
    if (
      !current ||
      !fresh ||
      !m ||
      m.intent.run_id !== run.id ||
      !isManaged(ctx, card.id) ||
      p.version !== policy.version ||
      p.mode !== 'auto' ||
      p.goal !== 'release' ||
      guard(ctx, m, current, p) ||
      current.depends_on.some((id) => {
        const c = ctx.repos.cards.get(id);
        const origin = ctx.repos.automation.byCard(id);
        return (
          !c ||
          c.archived ||
          c.project_id !== current.project_id ||
          ctx.repos.columns.get(c.column_id)?.role !== 'done' ||
          (origin && origin.intent.state !== 'done') ||
          (c.kind === 'code' && c.pr && c.pr.state !== 'merged')
        );
      }) ||
      followUps(ctx, card.id).some((t) => t.archived || t.role !== 'done')
    )
      return;
    const proof = evidenceFor(ctx, current, fresh, p);
    if (!proof?.mergedSha || !proof.scope || proof.repo_id !== p.repo_id) return;
    const { reason } = evaluateQuality(ctx, current, fresh, p);
    if (reason !== 'release_missing' && reason !== 'release_unhealthy') return;
    return { current, m, p, fresh, proof, reason };
  };
  const bound = (data: z.infer<typeof identity>) =>
    data.project === card.project_id &&
    data.repository === policy.repo_id &&
    data.run === run.id &&
    data.card === card.id &&
    data.policy_version === policy.version &&
    data.branch === policy.branch;

  try {
    if (!privateDir(dir, dataDir)) return;
    const result = await readPrivate(dir, run.id + '.json').catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e;
      return undefined;
    });
    const initial = live();
    if (!initial) return;
    if (result !== undefined) {
      const receipt = releaseReceipt.safeParse(result).data;
      if (receipt && bound(receipt) && consistent(ctx, receipt))
        recordRelease(ctx, initial.current, initial.fresh, initial.p, initial.proof, receipt);
      return;
    }
    if (
      !out ||
      out === dir ||
      !privateDir(out, dataDir) ||
      initial.reason !== 'release_missing' ||
      releaseBlocked(ctx, card.project_id)
    )
      return;
    const ops = ctx.repos.automation;
    const stage = ops.operation(key(run.id, 'staging')) ? 'production' : 'staging';
    const operation = key(run.id, stage);
    if (ops.operation(operation)) return;
    const name = run.id + '.' + stage + '.json';
    const g = grant.safeParse(await readPrivate(dir, name)).data;
    if (
      !g ||
      !bound(g) ||
      g.stage !== stage ||
      g.revision !== initial.proof.mergedSha ||
      !permit(ctx, g, initial.fresh)
    )
      return;
    const request = {
      operation,
      ...scope(g),
      stage,
      revision: g.revision,
      artifact: g.artifact,
      previous: g.previous,
      authorized_at: g.authorized_at,
      expires_at: g.expires_at,
    };
    const reserved = () =>
      atomically(ctx, () => {
        const state = live();
        if (
          !state ||
          state.reason !== 'release_missing' ||
          state.proof.mergedSha !== g.revision ||
          !permit(ctx, g, state.fresh) ||
          releaseBlocked(ctx, card.project_id) ||
          ops.operation(operation) ||
          !privateDir(dir, dataDir) ||
          !privateDir(out, dataDir)
        )
          return false;
        ops.operations.create({
          card_id: card.id,
          root_id: state.m.root_id,
          operation,
          state: 'pending',
          fingerprint: fingerprint(scope(g), stage, g),
        });
        ctx.repos.auditLog.create({
          action: 'automation.release_requested',
          actor: 'system',
          target: card.id,
          details: request,
        });
        return true;
      });
    await publishOnce(out, name, request, reserved);
  } catch {
    // Missing permissions, unreadable records and ambiguous writes never trigger a fallback.
    // A durable operation without a receipt needs reconciliation, never automatic redelivery.
    return;
  }
}
