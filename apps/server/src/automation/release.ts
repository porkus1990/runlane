/** Operator-controlled receipts. No card field, webhook or agent may supply deployment commands,
 * thresholds or URLs. A release goal never grants permission to deploy or roll back. */
import { privateDir, publishOnce, readOptional, readPrivate } from './release-io.ts';
import type { z } from 'zod';
import { idSchema, type Card, type Run } from '@runlane/shared';
import type { AutomationPolicy } from '@runlane/shared/automation';
import { addSystemComment } from '../board/system-comments.ts';
import { storeCard } from '../board/cards.ts';
import { apiCard } from '../board/common.ts';
import { atomically } from '../runs/transitions.ts';
import { followUps } from '../runs/follow-ups.ts';
import { evaluateQuality } from './quality.ts';
import { stepReady, stepAccepted } from './steps.ts';
import { evidencePermitsHandoff } from './plan-evidence.ts';
import type { AppContext } from '../context.ts';
import { evidenceFor, type Evidence } from './quality-evidence.ts';
import { getPolicy, guard, hash, isManaged, dependencies, reservedMicros } from './store.ts';

import { postAdapter } from './quality-socket.ts';
import {
  grant,
  rollback,
  requestFor,
  task,
  validGrant,
  workerReply,
  type Task,
  identity,
  invalid,
  unhealthy,
  scope,
  releaseReceipt,
  releaseDecision,
  type Grant,
  type ReleaseReceipt,
} from './release-protocol.ts';
export { releaseDecision, releaseReceipt, type ReleaseReceipt } from './release-protocol.ts';
const RELEASE_EVENT = 'automation.release_checked';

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
export function releaseBlocked(ctx: AppContext, project: string) {
  // An incident can be archived or the board may not have a safe incident column.
  // Independently of the visible incident, require evidence of recovery.
  for (const m of ctx.repos.automation.inProject(project)) {
    if (m.intent.goal !== 'release') continue;
    const last = ctx.repos.cardEvents
      .listByCard(m.card_id)
      .findLast((e) => e.actor === 'system' && e.type === RELEASE_EVENT);
    if (last && last.payload.verdict !== 'released' && last.payload.verdict !== 'rolled_back')
      return true;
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

const key = (id: string, stage: Task['stage']) => 'release:' + id + ':' + stage;
const fingerprint = (
  data: z.infer<typeof identity>,
  stage: Task['stage'],
  target: Pick<Grant, 'revision' | 'artifact' | 'previous'>,
) => hash([data, stage, target.revision, target.artifact, target.previous]);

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
    authorized = Date.parse(g.authorized_at);
  if (!run.finished_at || authorized < Date.parse(run.finished_at) || !validGrant(g, now))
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
      (m.origin === 'plan' ? stepReady(ctx, current) : dependencies(ctx, current)) ||
      (policy.budget_usd !== null &&
        reservedMicros(ctx, m.root_id) > Math.floor(policy.budget_usd * 1e6)) ||
      followUps(ctx, card.id).some((t) => t.archived || t.role !== 'done')
    )
      return;
    const proof = evidenceFor(ctx, current, fresh, p);
    if (!proof?.mergedSha || !proof.scope || proof.repo_id !== p.repo_id) return;
    if (
      m.origin === 'plan' &&
      !stepAccepted(ctx, current, run.id) &&
      !evidencePermitsHandoff(ctx, current, fresh, p, proof)
    )
      return;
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
    const raw = await readOptional(dir, run.id + '.json');
    const initial = live();
    if (!initial) return;
    const ops = ctx.repos.automation;
    const withWorker = ctx.config.releaseWorker === true;
    const receipt = raw === undefined ? undefined : releaseReceipt.parse(raw);
    if (receipt) {
      if (!bound(receipt) || !consistent(ctx, receipt)) return;
      recordRelease(ctx, initial.current, initial.fresh, initial.p, initial.proof, receipt);
      if (
        !withWorker ||
        receipt.migration !== 'none' ||
        releaseDecision(receipt, initial.proof.mergedSha!) !== 'offer_rollback' ||
        ops.operation(key(run.id, 'production'))?.state !== 'confirmed'
      )
        return;
    }
    if (!out || out === dir || !privateDir(out, dataDir)) return;
    const staged = ops.operation(key(run.id, 'staging'));
    const stage = receipt
      ? 'rollback'
      : !staged || (withWorker && staged.state !== 'confirmed')
        ? 'staging'
        : 'production';
    const operation = key(run.id, stage);
    const name = run.id + '.' + stage + '.json';
    const prior = ops.operation(operation);
    if (prior?.state === 'confirmed' || (prior && !withWorker)) return;
    const usable = () => {
      const state = live();
      if (
        !state ||
        initial.proof.mergedSha !== state.proof.mergedSha ||
        !privateDir(dir, dataDir) ||
        !privateDir(out, dataDir)
      )
        return;
      if (stage === 'rollback') {
        const last = ctx.repos.cardEvents
          .listByCard(card.id)
          .findLast((e) => e.type === RELEASE_EVENT && e.actor === 'system');
        if (
          state.reason !== 'release_unhealthy' ||
          last?.payload.verdict !== 'offer_rollback' ||
          last.payload.run_id !== run.id
        )
          return;
      } else if (state.reason !== 'release_missing' || releaseBlocked(ctx, card.project_id)) return;
      return state;
    };
    if (!usable()) return;
    let request: Task;
    if (!prior) {
      const g = (stage === 'rollback' ? rollback : grant).parse(await readPrivate(dir, name));
      if (!bound(g) || g.stage !== stage || !validGrant(g) || g.migration !== 'none') return;
      if (g.stage === 'rollback') {
        if (
          !receipt ||
          g.previous !== initial.proof.mergedSha ||
          g.revision !== receipt.production.previous ||
          g.migration !== receipt.migration ||
          Date.parse(g.authorized_at) > Date.parse(receipt.production_authorized_at)
        )
          return;
      } else if (g.revision !== initial.proof.mergedSha || !permit(ctx, g, initial.fresh)) return;
      request = requestFor(g);
      const reserve = () =>
        atomically(ctx, () => {
          const state = usable();
          if (!state || !validGrant(g) || ops.operation(operation)) return false;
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
      if (!(await publishOnce(out, name, request, reserve))) return;
    } else {
      request = task.parse(await readPrivate(out, name));
      if (
        !bound(request) ||
        request.operation !== operation ||
        request.stage !== stage ||
        prior.fingerprint !== fingerprint(scope(request), stage, request)
      )
        return;
    }
    if (!withWorker || !usable()) return;
    const call = async (path: string, data: object) =>
      workerReply.parse(await postAdapter(out, dataDir, 'worker.sock', path, data, 10_000));
    let state = await call('/v1/inspect', request);
    if (state.state === 'prepared') {
      // Re-read the live grant after preflight, then durably mark the attempt before sending.
      const activate = atomically(ctx, () => {
        const op = ops.operation(operation);
        if (op?.state !== 'pending' || !usable() || !validGrant(request)) return false;
        ops.operations.update(op.id, { state: 'submitted' });
        ctx.repos.auditLog.create({
          action: 'automation.release_submitted',
          actor: 'system',
          target: card.id,
          details: { operation },
        });
        return true;
      });
      if (!activate) return;
      state = await call('/v1/commit', { request, ticket: state.ticket });
    }
    if (state.state !== 'observed' || !usable()) return;
    const s = state.observation;
    if (
      s.revision !== request.revision ||
      s.artifact !== request.artifact ||
      s.previous !== request.previous ||
      invalid(s) ||
      Date.parse(s.observed_until) > Date.now() ||
      Date.parse(s.deployed_at) < Date.parse(request.authorized_at) ||
      Date.parse(s.deployed_at) >= Date.parse(request.expires_at)
    )
      return;
    // The full production receipt (including incident and baseline) is consumed on the next pass.
    if (stage === 'production' || unhealthy(s)) return;
    atomically(ctx, () => {
      const op = ops.operation(operation);
      if (!op || op.state !== 'submitted' || !usable()) return;
      ops.operations.update(op.id, { state: 'confirmed' });
      const verdict = stage === 'rollback' ? 'rolled_back' : 'staged';
      const payload = {
        run_id: run.id,
        version: policy.version,
        merged: initial.proof.mergedSha,
        verdict,
        revision: s.revision,
        artifact: s.artifact,
        observed_until: s.observed_until,
      };
      const type = stage === 'rollback' ? RELEASE_EVENT : 'automation.staged';
      ctx.repos.cardEvents.create({ card_id: card.id, type, actor: 'system', payload });
      ctx.repos.auditLog.create({
        action: 'automation.' + verdict,
        actor: 'system',
        target: card.id,
        details: payload,
      });
      if (stage !== 'rollback') return;
      const incident = ctx.repos.cards
        .listByProject(card.project_id)
        .find(
          (c) =>
            c.external_ref?.provider === 'runlane' &&
            c.external_ref.type === 'release_incident' &&
            c.external_ref.id === 'automation.release.' + run.id,
        );
      if (!incident) return;
      ctx.repos.cardEvents.create({
        card_id: incident.id,
        type: 'automation.rolled_back',
        actor: 'system',
        payload,
      });
      addSystemComment(ctx, incident.id, 'release.rollback_verified', { revision: s.revision });
    });
  } catch {
    // Missing permissions, unreadable records and ambiguous writes never trigger a fallback.
    // The reserved operation remains available for read-only reconciliation.
    return;
  }
}
