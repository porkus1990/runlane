import { routeCode } from '../automation/routing.ts';
import { ownedCard, runsUsedUp } from '../automation/owner.ts';
import { fundRun, isManaged } from '../automation/store.ts';
import { runLimits } from './limits.ts';
import type { AppContext } from '../context.ts';
import { openRunOf } from './state.ts';
import { RESTRICTABLE, LEASE_MS, type EnqueueOptions } from './common.ts';
import { runRepository, fallbackExecutor, buildRunPrompt } from './content.ts';
import { runnerMatches, chooseRunModel } from './capacity.ts';
import type { RunJournal } from './journal.ts';
import { confirmByStart, ensureReconciled } from './external.ts';
import { createRepositories } from '@runlane/db';
import {
  assertRunKnowledgeCurrent,
  knowledgeFrom,
  runKnowledgeEntries,
} from '../planning/context.ts';
import { assignmentRequired, dispatchPlan } from '../planning/dispatch.ts';
import { digest, stale } from '../planning/service.ts';
import { withPlanHandoffs } from '@runlane/prompts';
import { executionProfileOf, type Run } from '@runlane/shared';
import { approvalLevel } from '../approvals/store.ts';
import { addComment } from '../board/cards.ts';
import { addSystemComment } from '../board/system-comments.ts';
import { AppError, notFound } from '../errors.ts';
import { runnerHub } from '../runners/hub.ts';
import { costBlocked, rejectCost, reserveCost } from './costs.ts';
import { appSelection, isGithubApp } from '../git/github-app.ts';
import { maxRunsPerCard } from './settings.ts';
import { countedToday } from './daily.ts';
import { RUN_LOST } from './lost.ts';
import { hintSection, pendingHints, takesHints } from './messages.ts';

const executionBlocked = (code: 'unknown_profile' | 'vm_unavailable' | 'no_shell_executor') =>
  new AppError(
    422,
    'execution.' + code,
    {
      unknown_profile: 'Das Ausführungsprofil dieses Projekts ist ungültig.',
      vm_unavailable: 'Für dieses Projekt ist kein freigegebener kurzlebiger VM-Runner verfügbar.',
      no_shell_executor: 'Der gewählte Agent unterstützt keine Läufe ohne Shell.',
    }[code],
  );

/** Puts a new run into the queue, with its job, cost reservation and plan attempt. */
export class RunQueue {
  #ctx: AppContext;
  #journal: RunJournal;

  constructor(ctx: AppContext, journal: RunJournal) {
    this.#ctx = ctx;
    this.#journal = journal;
  }

  /** Creates a queued run with its job and offers it to the runners. */
  enqueue(cardId: string, options: EnqueueOptions): Run {
    const ctx = this.#ctx;
    const card = ctx.repos.cards.get(cardId);
    if (!card) throw notFound();
    const project = ctx.repos.projects.get(card.project_id)!;
    if (card.archived || project.archived) {
      throw new AppError(409, 'board.card_archived', 'Die Karte ist archiviert.');
    }
    const assignment = options.planAssignment;
    if (Boolean(ctx.repos.plans.stepForCard(card.id)) !== Boolean(assignment))
      throw assignmentRequired();
    const payloadDigest = assignment && digest(['dispatch', card.id, assignment]);
    const replay = (repos: typeof ctx.repos) => {
      if (!assignment) return undefined;
      const operation = repos.planningOperations.find(
        project.id,
        options.actor,
        assignment.operation_id,
      );
      if (!operation) return undefined;
      if (operation.payload_digest !== payloadDigest) throw stale();
      const run = repos.runs.get(operation.target_id);
      if (!run || run.card_id !== card.id) throw stale();
      return run;
    };
    const previous = replay(ctx.repos);
    if (previous) return previous;
    const knowledge = runKnowledgeEntries(ctx, card);
    if (options.parent && (options.answer || options.approval || options.feedback !== undefined)) {
      assertRunKnowledgeCurrent(ctx, options.parent.id, card);
    }
    const executionProfile = executionProfileOf(project.defaults);
    if (!executionProfile) throw executionBlocked('unknown_profile');
    if (executionProfile === 'isolated') throw executionBlocked('vm_unavailable');
    if (openRunOf(this.#ctx, card.id)) {
      throw new AppError(409, 'runs.active', 'Für diese Karte läuft schon ein Lauf.');
    }
    const order = options.actor === 'system' && !options.requeue ? ownedCard(ctx, card) : null;
    if (order?.intent.held && !options.answer && !options.approval)
      throw new AppError(409, 'automation.held', 'Die Karte ist zurückgestellt.');
    if (order && runsUsedUp(ctx, card.id, options.parent ?? null))
      throw new AppError(
        409,
        'automation.run_limit',
        'Die Höchstzahl automatischer Läufe ist erreicht.',
      );
    const repo = runRepository(this.#ctx, card);
    if (
      card.kind === 'code' &&
      !repo &&
      (card.agent_config.repo_id ||
        ctx.repos.projectRepos.listByProject(card.project_id).length > 1)
    )
      throw new AppError(
        409,
        'runs.not_ready',
        'Bitte ein eindeutiges Repository für diese Karte wählen.',
        { missing: ['Repository'] },
      );
    if (repo?.provider === 'github' && repo.connection_id && isGithubApp(ctx, repo.connection_id)) {
      appSelection(ctx, repo.connection_id, repo);
    }
    const parentId = options.parent?.id;
    const stopping = parentId && runnerHub(ctx).hasAssignedRun(parentId) ? parentId : undefined;
    // "Jetzt umsteuern" settles its own marker (`messages.ts`).
    const byStart = !options.hints && !isManaged(ctx, card.id);
    ensureReconciled(ctx, card.id, stopping, byStart ? options.actor : undefined);
    const earlier = ctx.repos.runs.listByCard(card.id);
    if (earlier.some(({ id }) => ctx.repos.costs.hold(id)?.state === 'uncertain')) {
      throw new AppError(
        422,
        'costs.unsettled',
        'Für einen früheren Versuch fehlt die Endabrechnung.',
      );
    }
    const limit = maxRunsPerCard(ctx);
    const uncounted = Boolean(options.automaticRetry || options.repair || options.byPerson);
    const free = options.answer || options.approval || options.requeue || uncounted;
    if (!free && countedToday(ctx, card.id, earlier) >= limit) {
      throw new AppError(
        409,
        'runs.daily_limit',
        `Für diese Karte sind heute schon ${limit} Läufe gestartet worden.`,
        { limit },
      );
    }

    const { parent = null, feedback, answer, approval, trigger } = options;
    const requestedLevel = options.level ?? approvalLevel(card, project, trigger?.approval_level);
    const level =
      project.defaults.independent_approval && requestedLevel === 'none'
        ? 'external'
        : requestedLevel;
    const config = card.agent_config;
    const model =
      config.model ??
      trigger?.model ??
      project.defaults.model ??
      ctx.repos.settings.getValue('default_model');
    const continuation =
      parent && ctx.repos.automation.operation('run:' + parent.id) ? parent.executor : undefined;
    let executor =
      config.executor ??
      continuation ??
      trigger?.executor ??
      project.defaults.executor ??
      fallbackExecutor(this.#ctx, parent, card);
    const hints = takesHints(options) ? pendingHints(ctx, card.id) : [];
    let prompt = buildRunPrompt(
      this.#ctx,
      card,
      project,
      level,
      parent,
      knowledge,
      feedback,
      answer,
      approval,
    );
    if (hints.length && !options.hints) prompt += '\n\n' + ctx.redactor.redact(hintSection(hints));
    if (
      options.mandate &&
      !assignment &&
      !parent &&
      model === 'auto' &&
      level !== 'plan' &&
      level !== 'every_step' &&
      executionProfile === 'trusted'
    ) {
      executor = routeCode(ctx, card, project, executor, prompt);
    }
    if (executionProfile === 'no_shell' && !RESTRICTABLE.includes(executor)) {
      throw executionBlocked('no_shell_executor');
    }
    const strictCostRequired = project.defaults.strict_budget === true;
    if (costBlocked(ctx.repos, executor)) rejectCost('blocked');
    // Rework, answers and decisions continue the agent's session. Skipping to a new
    // project skeleton or explicitly retrying starts a new session.
    const resumeSession =
      (feedback !== undefined || answer || approval) && approval?.kind !== 'create_repo';
    const { run, replayed } = ctx.db.transaction(
      (tx) => {
        const repos = createRepositories(tx);
        const existing = replay(repos);
        if (existing) return { run: existing, replayed: true };
        const currentCard = repos.cards.get(card.id);
        const currentProject = repos.projects.get(project.id);
        const runner = assignment && repos.runners.get(assignment.runner_id);
        if (assignment && (!currentCard || !currentProject || !runner)) throw notFound();
        const dispatch =
          assignment &&
          dispatchPlan(
            { ...ctx, repos },
            currentCard!,
            currentProject!,
            runner!,
            assignment.revision,
          );
        const selected = dispatch
          ? {
              ...dispatch.costCard,
              agent_config: {
                ...dispatch.costCard.agent_config,
                runner_selector: { runner_id: runner!.id },
              },
            }
          : card;
        if (dispatch && !runnerMatches(this.#ctx, runner!, { executor }, selected, currentProject!))
          throw assignmentRequired();
        const { selection, cost } = chooseRunModel(
          { ...ctx, repos },
          selected,
          currentProject ?? project,
          executor,
          model,
          dispatch ? withPlanHandoffs(prompt, dispatch.handoffs) : prompt,
        );
        if (
          cost.reason &&
          (strictCostRequired || ['blocked', 'insufficient'].includes(cost.reason))
        )
          rejectCost(cost.reason);
        if (selection.blocked)
          throw new AppError(
            422,
            'models.ineligible',
            'Für diesen Auftrag ist kein passendes Modell verfügbar.',
          );
        if (byStart) confirmByStart({ ...ctx, repos }, card.id, options.actor);
        const notBefore =
          options.limitedModel === undefined || options.limitedModel === selection.model
            ? (options.notBefore ?? null)
            : null;
        const created = repos.runs.create({
          card_id: card.id,
          attempt: (earlier.at(-1)?.attempt ?? 0) + 1,
          executor,
          model: selection.model,
          prompt,
          session_ref: resumeSession ? (parent?.session_ref ?? null) : null,
          parent_run_id: parent?.id ?? null,
          not_before: notBefore,
        });
        const funded = fundRun(
          { ...ctx, repos },
          card,
          created,
          Math.min(
            runLimits(ctx, card, project).max_cost_usd ?? Infinity,
            dispatch?.costCard.agent_config.max_cost_usd ?? Infinity,
          ),
          !!options.mandate,
        );
        repos.jobs.create({
          type: 'run',
          run_id: created.id,
          run_at: notBefore ?? new Date().toISOString(),
          payload: {
            ...(funded !== undefined ? { soft_max_cost_usd: funded } : {}),
            approval_level: level,
            execution_profile: executionProfile,
            ...(card.kind === 'code' && repo ? { repo_id: repo.id } : {}),
            ...(resumeSession && { resume_session: true }),
            ...(feedback !== undefined && card.kind === 'code' ? { merge_base: true } : {}),
            ...(strictCostRequired ? { strict_cost_required: true } : {}),
            ...(dispatch && !strictCostRequired && funded === undefined
              ? { soft_max_cost_usd: dispatch.costCard.agent_config.max_cost_usd }
              : {}),
          },
        });
        // Something follows a run that was given up: its old assignment is stale from now on.
        for (const event of repos.cardEvents.listByCard(card.id)) {
          if (event.type !== RUN_LOST) continue;
          const given = repos.runs.get(String(event.payload.run_id));
          if (given && given.epoch === event.payload.epoch)
            repos.runs.update(given.id, { epoch: (given.epoch ?? 0) + 1 });
        }
        repos.cardEvents.create({
          card_id: card.id,
          type: 'run_queued',
          actor: options.actor,
          payload: {
            run_id: created.id,
            attempt: created.attempt,
            ...(uncounted ? { uncounted: true } : {}),
            ...(options.repair ? { repair: options.repair } : {}),
            ...(options.byPerson ? { person: true } : {}),
            ...(selection.independent_review ? { independent_review: true } : {}),
          },
        });
        for (const hint of hints)
          repos.runMessages.update(hint.id, {
            state: 'used',
            used_run_id: created.id,
            reason: null,
          });
        if (knowledge.length)
          repos.runKnowledge.create({ run_id: created.id, refs: knowledgeFrom(knowledge) });
        if (assignment && dispatch) {
          const now = new Date();
          reserveCost(
            repos,
            dispatch.costCard,
            currentProject!,
            created,
            runner!,
            now,
            new Date(now.getTime() + LEASE_MS).toISOString(),
          );
          if (!strictCostRequired) {
            const usd = dispatch.costCard.agent_config.max_cost_usd!;
            addSystemComment({ ...ctx, repos }, created.card_id, 'budget.soft_limit', {
              usd: usd.toFixed(2),
            });
          }
          repos.plans.attempts.create({
            plan_step_id: dispatch.step.id,
            run_id: created.id,
            runner_id: assignment.runner_id,
            attempt_no: dispatch.attempt,
            requested_by: options.actor,
            handoff_inputs: dispatch.inputs,
            inputs_received_at: now.toISOString(),
          });
          repos.planningOperations.create({
            project_id: project.id,
            actor: options.actor,
            operation_id: assignment.operation_id,
            payload_digest: payloadDigest!,
            target_id: created.id,
            version: assignment.revision,
          });
        }
        return { run: created, replayed: false };
      },
      { behavior: 'immediate' },
    );
    if (replayed) return run;
    // As comments they stay part of the task for every later run of the card.
    for (const hint of hints)
      addComment(ctx, card.id, { body: hint.body, kind: 'comment' }, hint.author);
    this.#journal.publish(run);
    // Not inside a surrounding transaction: a runner could claim what is not committed yet.
    ctx.events.defer(() => runnerHub(ctx).wake());
    return run;
  }
}
