import { createRepositories, newId } from '@werkbank/db';
import {
  idSchema,
  knowledgeActionSchema,
  planDraftSchema,
  planCreateSchema,
  planDecisionSchema,
  planAcceptSchema,
  planHandoffRevokeSchema,
  planDispatchSchema,
  planPauseSchema,
  planReviseSchema,
} from '@werkbank/shared';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { permissions, visible } from '../auth/access.ts';
import { actorOf } from '../auth/guard.ts';
import { findProject } from '../board/common.ts';
import { AppError, notFound, parse } from '../errors.ts';
import { pauseKey, planError, stepForPlan } from '../planning/dispatch.ts';
import { handoffGraph, requireHandoffInputs, validateHandoff } from '../planning/handoffs.ts';
import { runService, runSummary } from '../runs/service.ts';
import { runnerAuthorized } from '../runners/execution.ts';
import { parsePlanningOutput } from '../planning/output.ts';
import {
  assertRunKnowledgeCurrent,
  knowledgeConflicts,
  latestKnowledge,
  resolveKnowledge,
  validKnowledge,
} from '../planning/context.ts';
import {
  preview,
  readRevision,
  recordOperation,
  saveRevision,
  sourceCard,
  stale,
  startCards,
  startKey,
  withoutSecrets,
} from '../planning/service.ts';

type Id = { Params: { id: string } };
const sessionOnly = { config: { sessionOnly: true } };
const versionQuery = z.strictObject({ revision: z.coerce.number().int().positive().optional() });
const knowledgeQuery = z.strictObject({ q: z.string().trim().max(200).default('') });

const planning: FastifyPluginAsync = async (app) => {
  const { ctx } = app;
  const { repos } = ctx;
  const projectOf = (request: FastifyRequest, id: string) => {
    const project = findProject(ctx, id);
    if (!visible(ctx, request.auth, project.id)) throw notFound();
    return project;
  };
  const capabilities = (request: FastifyRequest, project: string) => {
    const { permissions: access } = permissions(ctx, request.auth, project);
    return {
      edit: access?.edit !== false,
      manage: access?.manage !== false,
      review: access?.review !== false,
    };
  };
  const planOf = (request: FastifyRequest, id: string) => {
    const plan = repos.plans.get(id);
    if (!plan) throw notFound();
    return { plan, project: projectOf(request, plan.project_id) };
  };
  const writable = (
    request: FastifyRequest,
    project: ReturnType<typeof projectOf>,
    manage = false,
  ) => {
    const access = capabilities(request, project.id);
    if (!(manage ? access.manage : access.edit))
      throw new AppError(403, 'auth.forbidden', 'Keine Berechtigung.');
    if (project.archived)
      throw new AppError(409, 'planning.archived', 'Das Projekt ist archiviert.');
  };
  const result = (planId: string, version: number) => ({
    plan: repos.plans.get(planId)!,
    revision: readRevision(repos, planId, version),
  });

  app.get<Id>('/api/projects/:id/plans', sessionOnly, async (request) => {
    const project = projectOf(request, request.params.id);
    return {
      plans: repos.plans.byProject(project.id),
      enabled: repos.settings.findByKey(startKey(project.id))?.value === true,
      permissions: capabilities(request, project.id),
    };
  });

  app.put<Id>('/api/projects/:id/plan-start-policy', sessionOnly, async (request) => {
    const project = projectOf(request, request.params.id);
    writable(request, project, true);
    const input = parse(z.strictObject({ enabled: z.boolean() }), request.body);
    ctx.db.transaction((tx) => {
      const inTx = repos.settings.findByKey(startKey(project.id));
      if ((inTx?.value === true) === input.enabled) return;
      const updated = createRepositories(tx);
      updated.settings.setValue(startKey(project.id), input.enabled);
      updated.auditLog.create({
        actor: actorOf(request),
        action: 'planning.policy',
        target: project.id,
        details: input,
      });
    });
    return input;
  });

  app.get<Id>('/api/projects/:id/plan-output', sessionOnly, async (request) => {
    projectOf(request, request.params.id);
    return z.toJSONSchema(planDraftSchema);
  });

  // Read a finished research result as a draft. This route never schedules work.
  app.post<Id>('/api/projects/:id/plan-output', sessionOnly, async (request) => {
    const project = projectOf(request, request.params.id);
    writable(request, project);
    const input = parse(
      z.strictObject({
        run_id: idSchema,
        requirements: z.array(z.string().trim().min(1).max(1000)).min(1).max(100),
      }),
      request.body,
    );
    const run = repos.runs.get(input.run_id);
    const card = run && repos.cards.get(run.card_id);
    if (!card || card.project_id !== project.id || card.archived) throw notFound();
    if (card.kind !== 'research' && card.kind !== 'action') throw notFound();
    if (!run?.result?.completed || run.status !== 'succeeded') {
      throw new AppError(
        422,
        'planning.invalid_output',
        'Der Planungslauf hat keine fertige Ausgabe.',
      );
    }
    assertRunKnowledgeCurrent(ctx, run.id, card);
    const draft = parsePlanningOutput(run.result.summary, input.requirements);
    withoutSecrets(ctx, draft);
    resolveKnowledge(repos, project.id, draft.context_refs);
    return { draft };
  });

  app.post<Id>('/api/projects/:id/plans', sessionOnly, async (request, reply) => {
    const project = projectOf(request, request.params.id);
    writable(request, project);
    const input = parse(planCreateSchema, request.body);
    withoutSecrets(ctx, input);
    const operation = recordOperation(
      ctx,
      project.id,
      actorOf(request),
      input.operation_id,
      ['create', input],
      (tx) => {
        sourceCard(tx, project.id, input.source_card_id);
        const plan = tx.plans.create({
          project_id: project.id,
          source_card_id: input.source_card_id,
          current_revision: 1,
          state: 'draft',
        });
        saveRevision(tx, plan, 1, input.draft);
        tx.auditLog.create({
          actor: actorOf(request),
          action: 'planning.created',
          target: plan.id,
        });
        return { target_id: plan.id, version: 1 };
      },
    );
    return reply
      .status(operation.replayed ? 200 : 201)
      .send(result(operation.target_id, operation.version));
  });

  app.get<Id>('/api/plans/:id', sessionOnly, async (request) => {
    const { project, plan } = planOf(request, request.params.id);
    const { revision: wanted = plan.current_revision } = parse(versionQuery, request.query);
    const revision = readRevision(repos, plan.id, wanted);
    const graph = handoffGraph(ctx, project.id, revision.id);
    return {
      plan,
      revision,
      preview: preview(repos, project, plan, revision),
      paused: repos.settings.findByKey(pauseKey(plan.id))?.value === true,
      runners:
        capabilities(request, project.id).manage && plan.state === 'started'
          ? repos.runners
              .list()
              .filter((runner) => runnerAuthorized(ctx, runner, project, true))
              .map(({ id, name, status, capabilities, limits }) => ({
                id,
                name,
                status,
                executors: capabilities.executors,
                tools: capabilities.tools,
                slots: limits.max_parallel,
              }))
          : [],
      history: repos.plans
        .history(plan.id)
        .map(({ revision, created_at, approved_by }) => ({ revision, created_at, approved_by })),
      cards: repos.plans.stepsAt(revision.id).flatMap((step) => {
        const { id, key, card_id } = step;
        if (!card_id) return [];
        const attempts = repos.plans.attemptsOf(step.id);
        const last = attempts.at(-1);
        const run = last && repos.runs.get(last.run_id);
        const handoff = repos.plans.latestHandoff(id);
        const activeHandoff = graph.current(step);
        const inputsCurrent = !last || graph.receiptCurrent(step, last.handoff_inputs);
        return [
          {
            key,
            card_id,
            status: activeHandoff
              ? 'accepted'
              : !inputsCurrent || (handoff && run?.status === 'succeeded')
                ? 'review_required'
                : run?.status === 'succeeded'
                  ? 'review'
                  : (run?.status ?? 'pending'),
            run_id: run?.id ?? null,
            inputs_ready: graph.inputs(step) !== undefined,
            can_release: inputsCurrent && run?.status === 'succeeded',
            published: Boolean(
              handoff?.published ||
              attempts.some((attempt) => repos.runs.get(attempt.run_id)?.result?.pr_url),
            ),
            handoff: handoff
              ? {
                  id: handoff.id,
                  version: handoff.version,
                  released_at: handoff.created_at,
                  published: handoff.published,
                  revoked: Boolean(handoff.revoked_at),
                }
              : null,
          },
        ];
      }),
    };
  });

  app.post<Id>('/api/plans/:id/dispatch', sessionOnly, async (request, reply) => {
    const { project, plan } = planOf(request, request.params.id);
    writable(request, project, true);
    const input = parse(planDispatchSchema, request.body);
    const { cardId } = stepForPlan(repos, plan.id, input.revision, input.step);
    const run = runService(ctx).enqueue(cardId, {
      actor: actorOf(request),
      planAssignment: {
        operation_id: input.operation_id,
        revision: input.revision,
        runner_id: input.runner_id,
      },
    });
    return reply.status(201).send({ run: runSummary(run) });
  });

  app.post<Id>('/api/plans/:id/accept', sessionOnly, async (request) => {
    const { project, plan } = planOf(request, request.params.id);
    const { permissions: access } = permissions(ctx, request.auth, project.id);
    if (access?.review === false) throw new AppError(403, 'auth.forbidden', 'Keine Berechtigung.');
    if (project.archived) throw stale();
    const input = parse(planAcceptSchema, request.body);
    const actor = actorOf(request);
    const operation = recordOperation(
      ctx,
      project.id,
      actor,
      input.operation_id,
      ['accept', plan.id, input],
      (tx) => {
        const { step, cardId } = stepForPlan(tx, plan.id, input.revision, input.step);
        const attempt = tx.plans.attemptsOf(step.id).at(-1);
        const run = attempt && tx.runs.get(attempt.run_id);
        const requestedRun = tx.runs.get(input.run_id);
        if (requestedRun && requestedRun.card_id !== cardId) throw notFound();
        if (
          !attempt ||
          run?.id !== input.run_id ||
          run.card_id !== cardId ||
          run.status !== 'succeeded' ||
          !run.result?.completed
        ) {
          throw planError('review_pending', 'Für die Abnahme fehlt ein abgeschlossenes Ergebnis.');
        }
        if (attempt.requested_by === actor)
          throw new AppError(
            403,
            'planning.independent_review',
            'Die Abnahme benötigt eine unabhängige Person.',
          );
        const hold = tx.costs.hold(run.id);
        if (!hold || hold.state !== 'final')
          throw planError('cost_pending', 'Für die Abnahme fehlt die bestätigte Endabrechnung.');
        const previous = tx.plans.latestHandoff(step.id);
        if ((input.expected_handoff ?? 0) !== (previous?.version ?? 0)) throw stale();
        if (!input.handoff) throw planError('handoff_evidence', 'Die Übergabebelege fehlen.');
        const scoped = { ...ctx, repos: tx };
        requireHandoffInputs(handoffGraph(scoped, project.id, step.revision_id), step, attempt);
        assertRunKnowledgeCurrent(scoped, run.id);
        validateHandoff(scoped, step, run, input.handoff);
        const handoff = tx.plans.handoffs.create({
          step_id: step.id,
          attempt_id: attempt.id,
          version: (previous?.version ?? 0) + 1,
          released_by: actor,
          published: Boolean(run.result.pr_url),
          evidence: input.handoff,
        });
        tx.plans.attempts.update(attempt.id, {
          accepted_by: actor,
          accepted_at: handoff.created_at,
        });
        tx.auditLog.create({
          actor,
          action: 'planning.step_accepted',
          target: run.id,
          details: { handoff_id: handoff.id, version: handoff.version },
        });
        return { target_id: run.id, version: handoff.version };
      },
    );
    runService(ctx).stopStaleHandoffs(plan.id);
    return { run_id: operation.target_id, handoff_version: operation.version };
  });

  app.post<Id>('/api/plans/:id/revoke-handoff', sessionOnly, async (request) => {
    const { project, plan } = planOf(request, request.params.id);
    if (!capabilities(request, project.id).review)
      throw new AppError(403, 'auth.forbidden', 'Keine Berechtigung.');
    const input = parse(planHandoffRevokeSchema, request.body);
    const actor = actorOf(request);
    recordOperation(
      ctx,
      project.id,
      actor,
      input.operation_id,
      ['revoke', plan.id, input],
      (tx) => {
        const { step } = stepForPlan(tx, plan.id, input.revision, input.step);
        const handoff = tx.plans.latestHandoff(step.id);
        if (!handoff || handoff.version !== input.expected_handoff) throw stale();
        if (!handoff.revoked_at) {
          tx.plans.handoffs.update(handoff.id, {
            revoked_at: new Date().toISOString(),
            revoked_by: actor,
          });
          tx.auditLog.create({
            actor,
            action: 'planning.handoff_revoked',
            target: handoff.id,
            details: { version: handoff.version },
          });
        }
        return { target_id: handoff.id, version: handoff.version };
      },
    );
    runService(ctx).stopStaleHandoffs(plan.id);
    return { revoked: true };
  });

  app.post<Id>('/api/plans/:id/pause', sessionOnly, async (request) => {
    const { project, plan } = planOf(request, request.params.id);
    writable(request, project, true);
    const input = parse(planPauseSchema, request.body);
    const actor = actorOf(request);
    recordOperation(ctx, project.id, actor, input.operation_id, ['pause', plan.id, input], (tx) => {
      const current = tx.plans.get(plan.id);
      if (current?.state !== 'started' || current.current_revision !== input.revision)
        throw stale();
      tx.settings.setValue(pauseKey(plan.id), input.paused);
      tx.auditLog.create({
        actor,
        action: 'planning.pause',
        target: plan.id,
        details: { paused: input.paused },
      });
      return { target_id: plan.id, version: input.revision };
    });
    return { paused: repos.settings.findByKey(pauseKey(plan.id))?.value === true };
  });

  app.post<Id>('/api/plans/:id/revisions', sessionOnly, async (request, reply) => {
    const { project, plan } = planOf(request, request.params.id);
    writable(request, project);
    const input = parse(planReviseSchema, request.body);
    withoutSecrets(ctx, input);
    const operation = recordOperation(
      ctx,
      project.id,
      actorOf(request),
      input.operation_id,
      ['revise', plan.id, input],
      (tx) => {
        const live = tx.plans.get(plan.id)!;
        if (live.current_revision !== input.base_revision || live.state === 'started')
          throw stale();
        sourceCard(tx, project.id, live.source_card_id);
        const version = live.current_revision + 1;
        saveRevision(tx, live, version, input.draft);
        tx.plans.update(live.id, { state: 'draft', current_revision: version });
        tx.auditLog.create({
          actor: actorOf(request),
          action: 'planning.revised',
          target: plan.id,
          details: { version },
        });
        return { target_id: live.id, version };
      },
    );
    return reply
      .status(operation.replayed ? 200 : 201)
      .send(result(operation.target_id, operation.version));
  });

  for (const action of ['approve', 'start'] as const) {
    app.post<Id>('/api/plans/:id/' + action, sessionOnly, async (request) => {
      const { project, plan } = planOf(request, request.params.id);
      writable(request, project, true);
      const input = parse(planDecisionSchema, request.body);
      const actor = actorOf(request);
      const operation = recordOperation(
        ctx,
        project.id,
        actor,
        input.operation_id,
        [action, plan.id, input],
        (tx) => {
          const live = tx.plans.get(plan.id);
          const currentProject = tx.projects.get(project.id);
          if (!live || !currentProject) throw notFound();
          writable(request, currentProject, true);
          if (input.revision !== live.current_revision) throw stale();
          const revision = readRevision(tx, live.id, live.current_revision);
          const snapshot = preview(tx, currentProject, live, revision);
          if (!snapshot.digest || snapshot.digest !== input.digest) throw stale();
          if (action === 'approve') {
            if (live.state === 'started') throw stale();
            if (live.state !== 'approved' || revision.approval_digest !== input.digest) {
              tx.plans.revisions.update(revision.id, {
                approval_digest: input.digest,
                approved_by: actor,
              });
              tx.plans.update(live.id, { state: 'approved' });
              tx.auditLog.create({
                actor,
                action: 'planning.approved',
                target: live.id,
                details: { version: input.revision, digest: input.digest },
              });
            }
          } else {
            if (revision.approval_digest !== input.digest || live.state === 'draft') throw stale();
            if (live.state === 'approved') {
              if (tx.settings.findByKey(startKey(project.id))?.value !== true) {
                throw new AppError(
                  422,
                  'planning.disabled',
                  'Das Erstellen von Plankarten ist für dieses Projekt deaktiviert.',
                );
              }
              startCards(tx, currentProject, live, revision, actor);
              tx.auditLog.create({
                actor,
                action: 'planning.started',
                target: live.id,
                details: { version: input.revision },
              });
            }
          }
          return { target_id: live.id, version: revision.revision };
        },
      );
      if (action === 'start' && !operation.replayed) {
        ctx.events.publish({ type: 'project.planned_cards', project_id: project.id, data: {} });
      }
      return result(operation.target_id, operation.version);
    });
  }

  app.get<Id>('/api/projects/:id/knowledge', sessionOnly, async (request) => {
    const project = projectOf(request, request.params.id);
    const access = capabilities(request, project.id);
    const { q } = parse(knowledgeQuery, request.query);
    const history = repos.knowledge.history(project.id);
    const privateIds = new Set(
      latestKnowledge(history).flatMap((entry) =>
        entry.content.visibility === 'leads' ? [entry.entry_id] : [],
      ),
    );
    const readable = access.manage
      ? history
      : history.filter(
          (entry) => !privateIds.has(entry.entry_id) && entry.content.visibility === 'project',
        );
    const query = q.normalize('NFKC').toLowerCase();
    const matching = new Set(
      readable
        .filter((entry) =>
          [entry.content.title, entry.content.text, entry.content.source.reference]
            .join(' ')
            .normalize('NFKC')
            .toLowerCase()
            .includes(query),
        )
        .map((entry) => entry.entry_id),
    );
    const active = latestKnowledge(
      readable.filter((entry) => entry.status !== 'unverified'),
    ).filter((entry) => validKnowledge(entry, new Date().toISOString()));
    return {
      entries: readable.filter((entry) => matching.has(entry.entry_id)),
      active: active.map((entry) => ({ entry_id: entry.entry_id, version: entry.version })),
      conflicts: knowledgeConflicts(active).map((group) => group.map((entry) => entry.entry_id)),
      permissions: access,
    };
  });

  app.post<Id>('/api/projects/:id/knowledge', sessionOnly, async (request, reply) => {
    const project = projectOf(request, request.params.id);
    writable(request, project, true);
    const input = parse(knowledgeActionSchema, request.body);
    withoutSecrets(ctx, input);
    const actor = actorOf(request);
    const operation = recordOperation(
      ctx,
      project.id,
      actor,
      input.operation_id,
      ['knowledge', input],
      (tx) => {
        const current =
          input.action === 'create' ? null : tx.knowledge.latest(project.id, input.entry_id);
        if (input.action !== 'create' && !current) throw notFound();
        if (input.action !== 'create' && current!.version !== input.base_version) throw stale();
        if (input.action === 'confirm' && current!.status !== 'unverified') throw stale();
        if (input.action === 'archive' && current!.status === 'archived') throw stale();
        const entry = tx.knowledge.create({
          project_id: project.id,
          entry_id: current?.entry_id ?? newId(),
          version: (current?.version ?? 0) + 1,
          content:
            input.action === 'create' || input.action === 'replace'
              ? input.content
              : current!.content,
          status:
            input.action === 'confirm'
              ? 'confirmed'
              : input.action === 'archive'
                ? 'archived'
                : 'unverified',
          actor,
        });
        tx.auditLog.create({
          actor,
          action: 'knowledge.' + input.action,
          target: entry.entry_id,
          details: { version: entry.version },
        });
        return { target_id: entry.id, version: entry.version };
      },
    );
    if (!operation.replayed) {
      ctx.events.publish({ type: 'project.knowledge', project_id: project.id, data: {} });
    }
    return reply
      .status(operation.replayed ? 200 : 201)
      .send({ entry: repos.knowledge.get(operation.target_id) });
  });
};

export default planning;
