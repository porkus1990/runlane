import { checkAnswerAuthority } from '../automation/conventions.ts';
import type { AppContext } from '../context.ts';
import { getRun, levelOf, isParked, openQuestion, waitsForInput, dialogOf } from './state.ts';
import { ASKED, ANSWERED, DECIDED, type ApprovalInput, type RunCommands } from './common.ts';
import type { RunJournal } from './journal.ts';
import type { RunEnding } from './ending.ts';
import { callHash } from '@runlane/mcp-gateway';
import { assertRunKnowledgeCurrent } from '../planning/context.ts';
import {
  questionChoicesSchema,
  renderSystemText,
  systemLog,
  type QuestionChoices,
  isFinalStatus,
  type Actor,
  type Approval,
  type ApprovalLevel,
  type Run,
} from '@runlane/shared';
import { announce, approvalsOfRun, planApproved, ttlHours } from '../approvals/store.ts';
import { addComment } from '../board/cards.ts';
import { addSystemComment } from '../board/system-comments.ts';
import { AppError } from '../errors.ts';
import { runnerHub } from '../runners/hub.ts';
import { createProject, createRepoRequest } from '../new-project/service.ts';
import { newProjectPhase } from '../new-project/state.ts';
import { followRun, runActor } from './movement.ts';
import {
  atomically,
  continueOrReopen,
  reopenApproval,
  reopenQuestion,
  voidedAnswers,
} from './transitions.ts';

const NO_PLAN = renderSystemText('de', { code: 'approval.no_plan' });

/** Questions and approvals: asking, waiting without an agent, and going on after the answer. */
export class RunDialogs {
  #ctx: AppContext;
  #journal: RunJournal;
  #ending: RunEnding;
  #service: RunCommands;
  #creating = new Set<string>();

  constructor(ctx: AppContext, journal: RunJournal, ending: RunEnding, service: RunCommands) {
    this.#ctx = ctx;
    this.#journal = journal;
    this.#ending = ending;
    this.#service = service;
  }

  /** Answer to a question of the agent. */
  answer(
    runId: string,
    text: string,
    actor: Actor,
    input: { question_id?: string | undefined; option_id?: string | undefined } = {},
  ): Run {
    const run = getRun(this.#ctx, runId);
    if (run.status !== 'needs_input') {
      throw new AppError(409, 'runs.not_waiting', 'Der Lauf wartet nicht auf eine Antwort.');
    }
    checkAnswerAuthority(this.#ctx, run, actor, input.question_id);
    assertRunKnowledgeCurrent(this.#ctx, run.id);
    const voided = voidedAnswers(this.#ctx, run.card_id);
    const thread = this.#ctx.repos.cardComments.listByCard(run.card_id);
    const latest = thread.findLast(
      (c) =>
        (c.kind === 'question' && c.author === runActor(run.id)) ||
        (c.kind === 'answer' && !voided.has(c.id)),
    );
    if (latest?.kind === 'answer' || (input.question_id && input.question_id !== latest?.id)) {
      throw new AppError(409, 'runs.not_waiting', 'Diese Frage ist nicht mehr offen.');
    }
    if (input.option_id) {
      const event = this.#ctx.repos.cardEvents
        .listByCard(run.card_id)
        .findLast(
          (e) =>
            e.type === 'question_options' &&
            e.actor === runActor(run.id) &&
            e.payload.question_id === input.question_id,
        );
      const choices = questionChoicesSchema.safeParse(event?.payload.choices);
      if (
        !input.question_id ||
        !choices.success ||
        !choices.data.options.some((o) => o.id === input.option_id)
      ) {
        throw new AppError(409, 'runs.not_waiting', 'Diese Auswahl ist nicht mehr aktuell.');
      }
    }
    const clean = this.#ctx.redactor.redact(text);
    if (openQuestion(this.#ctx, run.id)) {
      return atomically(this.#ctx, () => this.#answerQuestion(run, clean, actor));
    }
    if (!runnerHub(this.#ctx).input(run.id, clean)) {
      throw new AppError(409, 'runs.runner_offline', 'Der Runner ist gerade nicht verbunden.');
    }
    this.#journal.store(run, { type: 'message', payload: { role: 'user', text: clean } });
    addComment(this.#ctx, run.card_id, { body: clean, kind: 'answer' }, actor);
    return run;
  }

  /**
   * Puts the question on the card and waits for the answer. The agent ends its turn afterwards;
   * the answer starts a run that continues the session (D-95).
   */
  askUser(runId: string, question: string, choices?: QuestionChoices): void {
    const run = getRun(this.#ctx, runId);
    if (openQuestion(this.#ctx, run.id)) {
      throw new AppError(409, 'runs.active', 'Es ist schon eine Rückfrage offen.');
    }
    const body = this.#ctx.redactor.redact(question);
    const redact = (value: string) => this.#ctx.redactor.redact(value);
    const safe =
      choices &&
      questionChoicesSchema.parse({
        ...choices,
        options: choices.options.map((o) => ({
          ...o,
          label: redact(o.label),
          answer: redact(o.answer),
          consequence: o.consequence && redact(o.consequence),
        })),
        rationale: choices.rationale && redact(choices.rationale),
      });
    const comment = addComment(
      this.#ctx,
      run.card_id,
      { body, kind: 'question' },
      runActor(run.id),
    );
    if (safe)
      this.#ctx.repos.cardEvents.create({
        card_id: run.card_id,
        type: 'question_options',
        actor: runActor(run.id),
        payload: { question_id: comment.id, choices: safe },
      });
    this.#journal.store(run, { type: 'status', payload: { status: 'needs_input', reason: ASKED } });
    this.#ending.advance(run, 'needs_input', body);
  }

  /**
   * Creates the approval (or returns the pending one) and lets the run wait for it. The agent ends
   * its turn; the decision starts a run that continues the session, so waiting costs no runtime.
   */
  requestApproval(runId: string, input: ApprovalInput, placeholder = false): Approval {
    const ctx = this.#ctx;
    const run = getRun(this.#ctx, runId);
    const pending = ctx.repos.approvals.listPending().find((a) => a.run_id === run.id);
    if (pending) return pending;
    // While a new project is planned, whatever is asked for becomes the gate before the
    // repository is created, with what would be created put together by the server.
    const card = ctx.repos.cards.get(run.card_id)!;
    const gate =
      (input.kind === 'plan' || input.kind === 'create_repo') &&
      newProjectPhase(ctx, card) === 'plan';
    const text = typeof input.request.text === 'string' ? input.request.text : input.text;
    const clean = ctx.redactor.redactDeep(gate ? createRepoRequest(ctx, card, text) : input);
    // Only the server says that the text is its own placeholder.
    delete clean.request.text_code;
    delete clean.request.locale;
    if (placeholder) clean.request.text_code = 'approval.no_plan';
    // Kept for the run that continues: the job, and with it a column's level, is gone by then.
    clean.request.level = levelOf(this.#ctx, run);
    const approval = ctx.repos.approvals.create({
      run_id: run.id,
      card_id: run.card_id,
      kind: clean.kind,
      request: { ...clean.request, title: clean.title },
      status: 'pending',
      expires_at: new Date(Date.now() + ttlHours(ctx) * 3_600_000).toISOString(),
    });
    this.#journal.store(run, {
      type: 'approval',
      payload: { approval_id: approval.id, status: 'pending' },
    });
    const unwritten = clean.request.text_code === 'approval.no_plan';
    const repoName = gate ? (clean.request.new_project as { name?: string })?.name : undefined;
    addSystemComment(
      ctx,
      run.card_id,
      repoName === undefined
        ? unwritten
          ? 'approval.requested_no_plan'
          : 'approval.requested'
        : unwritten
          ? 'approval.requested_repo_no_plan'
          : 'approval.requested_repo',
      repoName === undefined ? { title: clean.title } : { name: repoName },
      {
        kind: clean.kind === 'plan' || clean.kind === 'create_repo' ? 'plan' : 'comment',
        actor: runActor(run.id),
        rest: unwritten ? undefined : clean.text.trimEnd() || undefined,
      },
    );
    this.#ending.advance(run, 'awaiting_approval', undefined);
    announce(ctx, 'requested', approval);
    return approval;
  }

  /** A human decided. A run whose agent is still ending its turn is picked up at `finished`. */
  decided(approval: Approval, actor: Actor): void {
    const run = getRun(this.#ctx, approval.run_id);
    this.#journal.store(run, {
      type: 'approval',
      payload: { approval_id: approval.id, status: approval.status },
    });
    if (isParked(this.#ctx, run)) this.#decide(run, approval, actor);
  }

  /** The request ran out: the run is paused, not failed. */
  expired(approval: Approval): void {
    const run = getRun(this.#ctx, approval.run_id);
    if (isFinalStatus(run.status)) return;
    this.#journal.store(run, {
      type: 'approval',
      payload: { approval_id: approval.id, status: 'expired' },
    });
    addSystemComment(this.#ctx, run.card_id, 'approval.expired');
  }

  /** "Fortsetzen" of a paused run: the agent has to ask again. */
  resume(approval: Approval, actor: Actor): Run {
    const run = getRun(this.#ctx, approval.run_id);
    if (!isParked(this.#ctx, run)) {
      throw new AppError(409, 'runs.not_waiting', 'Der Lauf ist nicht pausiert.');
    }
    return atomically(this.#ctx, () => this.#continueAfter(run, approval, actor));
  }

  /** After a restart: creations that were approved but not finished. */
  resumeNewProjects(): void {
    for (const run of this.#ctx.repos.runs.listByStatus(['awaiting_approval'])) {
      if (!isParked(this.#ctx, run)) continue;
      const approval = approvalsOfRun(this.#ctx, run.id).findLast(
        (a) => a.kind === 'create_repo' && a.status === 'approved',
      );
      if (!approval) continue;
      continueOrReopen(
        this.#ctx,
        () => this.#decide(run, approval, approval.decided_by as Actor),
        (error) => reopenApproval(this.#ctx, getRun(this.#ctx, run.id), approval, error),
      );
    }
  }

  /**
   * Level `plan`: a run that ends without having asked (and without an approved plan) hands in its
   * last message as the plan, so nothing counts as done that nobody approved.
   */
  planOf(run: Run): Approval | undefined {
    const card = this.#ctx.repos.cards.get(run.card_id)!;
    const phase = newProjectPhase(this.#ctx, card);
    if (phase === 'plan') {
      const text = run.result?.summary || NO_PLAN;
      return this.requestApproval(
        run.id,
        { kind: 'create_repo', title: '', text, request: {} },
        !run.result?.summary,
      );
    }
    if (phase) return undefined;
    if (levelOf(this.#ctx, run) !== 'plan' || planApproved(this.#ctx, run)) return undefined;
    const text = run.result?.summary || NO_PLAN;
    return this.requestApproval(
      run.id,
      {
        kind: 'plan',
        title: 'Plan',
        text,
        request: { preview: 'plan', text, hash: callHash('werkbank', 'plan', { text }) },
      },
      !run.result?.summary,
    );
  }

  /** The agent is gone: the run waits for the decision, or goes on if it is there already. */
  parkForApproval(runId: string, approvalId: string): void {
    // A status report may have come after the request.
    this.#ending.advance(getRun(this.#ctx, runId), 'awaiting_approval', undefined);
    const run = getRun(this.#ctx, runId);
    this.#ending.close(run);
    this.#journal.publish(run);
    const approval = this.#ctx.repos.approvals.get(approvalId)!;
    if (approval.status === 'approved' || approval.status === 'rejected') {
      continueOrReopen(
        this.#ctx,
        () => this.#decide(run, approval, approval.decided_by as Actor),
        (error) => reopenApproval(this.#ctx, getRun(this.#ctx, run.id), approval, error),
      );
    } else {
      setImmediate(() => runnerHub(this.#ctx).wake());
    }
  }

  /** The asking agent has ended its turn. */
  park(run: Run): void {
    this.#ending.close(run);
    this.#journal.publish(run);
    const { answerId } = dialogOf(this.#ctx, run);
    if (answerId === null) {
      setImmediate(() => runnerHub(this.#ctx).wake());
      return;
    }
    // The answer arrived before the end of the turn: nobody waits for this result.
    continueOrReopen(
      this.#ctx,
      () => this.#continue(run),
      (error) => reopenQuestion(this.#ctx, getRun(this.#ctx, run.id), answerId, error),
    );
  }

  /** A rejection without a note ends the run; everything else goes back to the agent. */
  #decide(run: Run, approval: Approval, actor: Actor): void {
    const card = this.#ctx.repos.cards.get(run.card_id)!;
    if (
      approval.kind === 'create_repo' &&
      approval.status === 'approved' &&
      newProjectPhase(this.#ctx, card) === 'plan'
    ) {
      this.#ctx.events.defer(() => void this.#createProject(run, approval, actor));
      return;
    }
    if (approval.status !== 'rejected' || approval.note) {
      this.#continueAfter(run, approval, actor);
      return;
    }
    this.#journal.store(run, {
      type: 'status',
      payload: { status: 'cancelled', reason: 'rejected' },
    });
    this.#ending.end(run, 'cancelled', 'rejected', false);
    addSystemComment(this.#ctx, run.card_id, 'approval.rejected', undefined, { actor });
    // A refused action or research just waits for its owner (PLAN 6.6); nothing is broken.
    const refusedPlan = approval.kind === 'plan' && ['action', 'research'].includes(card.kind);
    followRun(this.#ctx, run.card_id, run.id, refusedPlan ? 'waiting' : 'failed');
  }

  /**
   * The approved repository is created before the run that fills it is queued. The planning run
   * stays parked meanwhile, so nothing else starts for the card.
   */
  async #createProject(run: Run, approval: Approval, actor: Actor): Promise<void> {
    if (this.#creating.has(run.id)) return;
    try {
      assertRunKnowledgeCurrent(this.#ctx, run.id);
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      this.#ending.fail(run, error.code);
      return;
    }
    this.#creating.add(run.id);
    try {
      await createProject(this.#ctx, approval, actor);
      if (!isFinalStatus(getRun(this.#ctx, run.id).status)) {
        atomically(this.#ctx, () =>
          this.#continueAfter(getRun(this.#ctx, run.id), approval, actor),
        );
      }
    } catch (error) {
      const reason = this.#ctx.redactor.redact((error as Error).message);
      this.#service.log('Neues Projekt fehlgeschlagen', error);
      if (!isFinalStatus(getRun(this.#ctx, run.id).status)) {
        const failed = systemLog('error', 'log.repo_create_failed', { message: reason });
        this.#journal.store(getRun(this.#ctx, run.id), failed);
        this.#ending.fail(getRun(this.#ctx, run.id), `Repository nicht angelegt: ${reason}`);
      }
    } finally {
      this.#creating.delete(run.id);
    }
  }

  #continueAfter(run: Run, approval: Approval, actor: Actor): Run {
    const card = this.#ctx.repos.cards.get(run.card_id)!;
    assertRunKnowledgeCurrent(this.#ctx, run.id, card);
    if (card.archived || this.#ctx.repos.projects.get(card.project_id)!.archived) {
      throw new AppError(409, 'board.card_archived', 'Die Karte ist archiviert.');
    }
    const level = approval.request.level as ApprovalLevel | undefined;
    this.#journal.store(run, { type: 'status', payload: { status: 'succeeded', reason: DECIDED } });
    const ended = this.#ending.end(run, 'succeeded', DECIDED, false);
    if (approval.note && actor !== 'system') {
      addComment(this.#ctx, run.card_id, { body: approval.note, kind: 'comment' }, actor);
    }
    return this.#service.enqueue(run.card_id, {
      actor: 'system',
      parent: ended,
      approval,
      ...(level ? { level } : {}),
    });
  }

  #answerQuestion(run: Run, text: string, actor: Actor): Run {
    if (dialogOf(this.#ctx, run).answer !== null) {
      throw new AppError(409, 'runs.not_waiting', 'Der Lauf wartet nicht auf eine Antwort.');
    }
    const card = this.#ctx.repos.cards.get(run.card_id)!;
    if (card.archived || this.#ctx.repos.projects.get(card.project_id)!.archived) {
      throw new AppError(409, 'board.card_archived', 'Die Karte ist archiviert.');
    }
    const typed = waitsForInput(this.#ctx, run.id);
    if (typed && !runnerHub(this.#ctx).input(run.id, text)) {
      throw new AppError(409, 'runs.runner_offline', 'Der Runner ist gerade nicht verbunden.');
    }
    // A terminal reports the typed answer itself.
    if (!typed) this.#journal.store(run, { type: 'message', payload: { role: 'user', text } });
    addComment(this.#ctx, run.card_id, { body: text, kind: 'answer' }, actor);
    // Still ending its turn: `finished` or its `needs_input` picks the answer up.
    if (isParked(this.#ctx, run)) this.#continue(run);
    return getRun(this.#ctx, run.id);
  }

  /** Ends the asking run and queues the one that gets the answer. */
  #continue(run: Run): void {
    const { question, answer } = dialogOf(this.#ctx, run);
    this.#journal.store(run, {
      type: 'status',
      payload: { status: 'succeeded', reason: ANSWERED },
    });
    const ended = this.#ending.end(run, 'succeeded', ANSWERED, false);
    this.#service.enqueue(run.card_id, {
      actor: 'system',
      parent: ended,
      answer: { question, answer: answer! },
    });
  }
}
