/**
 * The executor `cloud-github` (AP 5.4, D-250): a runner inside the server that starts the Runlane
 * workflow of the repository instead of a local agent. It speaks the runner protocol, so queue,
 * limits, budget, cancel and card movement work as for every other run.
 *
 * The GitHub run of a Runlane run is remembered as `runs.workdir` (its web address), so a restart
 * of the server picks it up again.
 */
import type { ErrLog } from '../log.ts';
import { createGithubProvider, ProviderError, type RepoRef } from '@runlane/providers';
import {
  branchName,
  connectionPair,
  gitSecret,
  HEARTBEAT_INTERVAL_MS,
  type Connection,
  type Message,
  type WireToRunner,
  type WireToServer,
} from '@runlane/runner-core';
import { restrictionOf } from '@runlane/runner-core/mcp';
import {
  executionProfileOf,
  isFinalStatus,
  RUNNER_PROTOCOL_VERSION,
  type Card,
  type Project,
  type ProjectRepo,
  type Run,
  type RunEventData,
  type RunResult,
  type RunUsage,
} from '@runlane/shared';
import {
  errorLog,
  renderSystemText,
  SystemError,
  systemLog,
  type SystemCode,
  type SystemParam,
  type SystemText,
} from '@runlane/shared';
import { addSystemComment } from '../board/system-comments.ts';
import { cardRef } from '../board/common.ts';
import type { AppContext } from '../context.ts';
import { gitService } from '../git/service.ts';
import { runRepo } from '../new-project/state.ts';
import { DEFAULT_MAX_COST_USD, DEFAULT_MAX_RUNTIME_MIN } from '../runs/settings.ts';
import { runnerHub } from '../runners/hub.ts';
import { executionCurrent } from '../runners/execution.ts';
import {
  actionsApi,
  LEGACY_WORKFLOW_FILE,
  WORKFLOW_FILE,
  type ActionsApi,
  type WorkflowJob,
} from './actions-api.ts';

export const CLOUD_EXECUTOR = 'cloud-github';
export const POLL_MS = 15_000;
/** GitHub accepts 65,535 characters for all inputs together. */
export const MAX_PROMPT_CHARS = 60_000;
/** Extra time for waiting in GitHub's queue before the server gives up. */
const QUEUE_GRACE_MIN = 15;
const MAX_PARALLEL = 5;
const MODEL = /^[A-Za-z0-9._:[\]-]+$/;
const RUN_URL = /\/actions\/runs\/(\d+)$/;

export interface CloudOptions {
  fetcher?: typeof fetch;
  pollMs?: number;
}

interface Job {
  run: Run;
  card: Card;
  project: Project;
  repo: ProjectRepo | null;
  prompt: string;
  token: string | undefined;
  /** The run must not have a shell (`runlane_restrict: no_shell`). */
  noShell: boolean;
  limits: { max_runtime_min: number; max_cost_usd: number | null };
  /** Next event number of the protocol. */
  seq: number;
  /** Set for a run that was already started before a restart. */
  githubRunId: number | null;
  branch: string | null;
  cancelled: boolean;
  wake: () => void;
}

interface Outcome {
  status: 'succeeded' | 'failed' | 'cancelled' | 'timed_out';
  exit_reason?: string;
  result?: RunResult | null;
  usage?: RunUsage | null;
}

interface AgentReport extends RunUsage {
  summary?: string;
}

export class CloudRunner {
  #ctx: AppContext;
  #options: CloudOptions;
  #connection: Connection | null = null;
  #jobs = new Map<string, Job>();
  #heartbeat: NodeJS.Timeout | null = null;
  #stopped = true;
  log: ErrLog = () => {};

  constructor(ctx: AppContext) {
    this.#ctx = ctx;
    this.#options = {};
  }

  configure(options: CloudOptions): void {
    this.#options = { ...this.#options, ...options };
  }

  get fetcher(): typeof fetch {
    return this.#options.fetcher ?? fetch;
  }

  get active(): number {
    return this.#jobs.size;
  }

  start(): void {
    if (!this.#stopped) return;
    this.#stopped = false;
    const resumed = this.#resume();
    this.#connect();
    this.#heartbeat = setInterval(
      () => this.#send({ type: 'heartbeat', running_runs: [...this.#jobs.keys()] }),
      HEARTBEAT_INTERVAL_MS,
    );
    this.#heartbeat.unref();
    for (const job of resumed) void this.#drive(job);
  }

  /** Leaves the runs at GitHub working; a restart picks them up. */
  stop(): void {
    this.#stopped = true;
    if (this.#heartbeat) clearInterval(this.#heartbeat);
    this.#connection?.close();
    this.#connection = null;
    for (const job of this.#jobs.values()) job.wake();
    this.#jobs.clear();
  }

  /** A webhook arrived: look at the runs now instead of waiting for the next poll. */
  nudge(repo?: RepoRef): void {
    for (const job of this.#jobs.values()) {
      if (!repo || (job.repo?.owner === repo.owner && job.repo.name === repo.name)) job.wake();
    }
  }

  #connect(): void {
    const [serverSide, side] = connectionPair();
    this.#connection = side;
    side.onMessage((data) => this.#receive(JSON.parse(data) as WireToRunner));
    side.onClose(() => {
      if (this.#stopped || this.#connection !== side) return;
      setTimeout(() => !this.#stopped && this.#connect(), 1000).unref();
    });
    runnerHub(this.#ctx).accept(serverSide, { kind: 'cloud' });
    this.#send({
      type: 'hello',
      protocol_version: RUNNER_PROTOCOL_VERSION,
      version: '1.0.0',
      capabilities: { executors: [CLOUD_EXECUTOR], os: 'github', tools: [], labels: ['cloud'] },
      limits: { max_parallel: MAX_PARALLEL, resources: {} },
      running_runs: [...this.#jobs.keys()],
    });
  }

  #send(message: WireToServer): void {
    this.#connection?.send(JSON.stringify(message));
  }

  #receive(message: WireToRunner): void {
    if (message.type === 'welcome') this.#claim();
    else if (message.type === 'assign') this.#assign(message);
    else if (message.type === 'cancel') {
      const job = this.#jobs.get(message.run_id);
      if (!job) return;
      job.cancelled = true;
      job.wake();
    }
  }

  #claim(): void {
    if (this.#jobs.size < MAX_PARALLEL) this.#send({ type: 'claim' });
  }

  #assign(assignment: Message<WireToRunner, 'assign'>): void {
    const { run, card, project, repo, prompt, secrets, limits, mcp_config } = assignment;
    if (
      executionProfileOf(project.defaults) !== 'trusted' ||
      (assignment.execution_profile && assignment.execution_profile !== 'trusted')
    ) {
      this.#send({
        type: 'finished',
        run_id: run.id,
        status: 'failed',
        exit_reason: 'execution.profile_changed',
        result: null,
        usage: null,
        session_ref: null,
      });
      this.#claim();
      return;
    }
    const restriction = restrictionOf(mcp_config);
    const job: Job = {
      // `plan` and `every_step` never get here (the run service refuses them); if one did, the
      // least the workflow can do is to withhold the shell.
      noShell: restriction !== undefined,
      run,
      card,
      project,
      repo,
      prompt,
      token: gitSecret(secrets, 'TOKEN'),
      limits,
      seq: 0,
      githubRunId: null,
      branch: null,
      cancelled: false,
      wake: () => {},
    };
    this.#jobs.set(run.id, job);
    this.#claim();
    void this.#drive(job);
  }

  /** Runs of this runner that were at GitHub when the server stopped. */
  #resume(): Job[] {
    const { repos } = this.#ctx;
    const runner = repos.runners.list().find((r) => r.kind === 'cloud');
    if (!runner) return [];
    const jobs: Job[] = [];
    for (const run of repos.runs.list()) {
      const id = RUN_URL.exec(run.workdir ?? '')?.[1];
      if (
        run.runner_id !== runner.id ||
        isFinalStatus(run.status) ||
        !id ||
        !executionCurrent(this.#ctx, run)
      )
        continue;
      const card = repos.cards.get(run.card_id)!;
      const project = repos.projects.get(card.project_id)!;
      const repo = runRepo(this.#ctx, card);
      if (!repo) continue;
      let token: string | undefined;
      try {
        token = gitSecret(
          gitService(this.#ctx).runSecrets(repo, run.id, {
            runnerKind: 'cloud',
            tokenProjectId: null,
            projectId: project.id,
          }),
          'TOKEN',
        );
      } catch (error) {
        this.log(`Cloud-Lauf ${run.id}`, error);
        continue;
      }
      const last = repos.runEvents.listByRun(run.id, -1).at(-1)?.seq ?? 0;
      const job: Job = {
        run,
        card,
        project,
        repo,
        prompt: run.prompt,
        token,
        limits: {
          max_runtime_min: card.agent_config.max_runtime_min ?? DEFAULT_MAX_RUNTIME_MIN,
          max_cost_usd: card.agent_config.max_cost_usd ?? DEFAULT_MAX_COST_USD,
        },
        seq: Math.floor(last / 1000) + 1,
        githubRunId: Number(id),
        noShell: false,
        branch: run.branch,
        cancelled: false,
        wake: () => {},
      };
      this.#jobs.set(run.id, job);
      jobs.push(job);
    }
    return jobs;
  }

  async #drive(job: Job): Promise<void> {
    let outcome: Outcome;
    try {
      outcome = await this.#execute(job);
    } catch (error) {
      if (error instanceof SystemError && !job.cancelled) {
        this.#emit(job, errorLog('error', error));
      }
      outcome = {
        status: 'failed',
        exit_reason: this.#ctx.redactor.redact((error as Error).message),
      };
    }
    // Stopped: the run goes on at GitHub and is picked up by the next start.
    if (this.#stopped || !this.#jobs.delete(job.run.id)) return;
    this.#send({
      type: 'finished',
      run_id: job.run.id,
      status: outcome.status,
      exit_reason: outcome.exit_reason ?? null,
      result: outcome.result ?? null,
      usage: outcome.usage ?? null,
      session_ref: null,
    });
    this.#claim();
  }

  #emit(job: Job, event: RunEventData): void {
    this.#send({ type: 'event', run_id: job.run.id, seq: job.seq++, event });
  }

  #info(
    job: Job,
    code: SystemCode,
    params?: Record<string, SystemParam>,
    level: 'info' | 'warn' = 'info',
  ): void {
    this.#emit(job, systemLog(level, code, params));
  }

  /** Interruptible: cancel, webhook and stop wake it early. */
  #sleep(job: Job): Promise<void> {
    if (job.cancelled) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, this.#options.pollMs ?? POLL_MS);
      timer.unref();
      job.wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }

  async #execute(job: Job): Promise<Outcome> {
    const { repo } = job;
    if (repo?.provider !== 'github') {
      throw new SystemError('log.cloud_github_only');
    }
    if (!job.token) throw new SystemError('log.cloud_no_connection');
    const { fetcher } = this;
    const api = actionsApi(job.token, fetcher);
    if (job.githubRunId === null) {
      const early = await this.#dispatch(job, repo, api);
      if (early) return early;
    } else {
      this.#info(job, 'log.cloud_restarted');
    }
    return this.#watch(job, repo, api, fetcher);
  }

  async #dispatch(job: Job, repo: ProjectRepo, api: ActionsApi): Promise<Outcome | null> {
    const { card, project, run } = job;
    this.#emit(job, { type: 'status', payload: { status: 'preparing' } });
    if (job.prompt.length > MAX_PROMPT_CHARS) {
      throw new SystemError('log.cloud_prompt_too_long', {
        length: job.prompt.length,
        max: MAX_PROMPT_CHARS,
      });
    }
    if (run.model && !MODEL.test(run.model)) throw new SystemError('log.cloud_bad_model');
    const workflowFile = await api.findWorkflow(repo);
    if (!workflowFile) {
      throw new SystemError('log.cloud_no_workflow', { file: WORKFLOW_FILE });
    }
    await this.#checkProtection(job, repo, api);
    if (job.card.agent_config.tools?.length) {
      this.#info(job, 'log.cloud_no_plugins', undefined, 'warn');
    }
    // A workflow installed before the rename only pushes to werkbank/*; the current one takes both.
    const prefix = workflowFile === LEGACY_WORKFLOW_FILE ? 'werkbank' : 'runlane';
    job.branch =
      card.branch?.startsWith(`${prefix}/`) ||
      (prefix === 'runlane' && card.branch?.startsWith('werkbank/'))
        ? card.branch
        : branchName(
            { ...project, defaults: { ...project.defaults, branch_prefix: prefix } },
            card,
          );
    if (job.cancelled) return { status: 'cancelled' };

    const budget = job.limits.max_cost_usd ?? DEFAULT_MAX_COST_USD;
    const inputs = {
      // Only sent when needed: a workflow copied before this input existed then refuses the run
      // instead of starting it with a shell.
      ...(job.noShell ? { shell: 'false' } : {}),
      run_id: run.id,
      prompt: job.prompt,
      branch: job.branch,
      base: repo.default_branch,
      model: run.model ?? '',
      max_budget_usd: String(budget),
      timeout_minutes: String(Math.ceil(job.limits.max_runtime_min)),
    };
    const started = await api
      .dispatch(repo, repo.default_branch, inputs, workflowFile)
      .catch((error: Error) => {
        if (!job.noShell || !/unexpected inputs/i.test(error.message)) throw error;
        throw new SystemError('log.cloud_old_workflow', { file: workflowFile });
      });
    job.githubRunId = started.workflow_run_id;
    this.#send({
      type: 'workspace',
      run_id: run.id,
      workdir: started.html_url,
      branch: job.branch,
    });
    this.#info(job, 'log.cloud_started', { url: started.html_url });
    return null;
  }

  async #checkProtection(job: Job, repo: ProjectRepo, api: ActionsApi): Promise<void> {
    const protection = await api.protection(repo, repo.default_branch);
    if (protection === 'protected') return;
    const note: SystemText =
      protection === 'unknown'
        ? { code: 'cloud.protection_unknown', params: { branch: repo.default_branch } }
        : {
            code: 'cloud.unprotected',
            params: { branch: repo.default_branch, repo: `${repo.owner}/${repo.name}` },
          };
    const text = renderSystemText('de', note);
    this.#info(job, note.code, note.params, 'warn');
    const stored = this.#ctx.redactor.redact(text);
    const known = this.#ctx.repos.cardComments
      .listByCard(job.card.id)
      .some((c) => c.author === 'system' && c.body === stored);
    if (!known) addSystemComment(this.#ctx, job.card.id, note.code, note.params);
  }

  async #watch(
    job: Job,
    repo: ProjectRepo,
    api: ActionsApi,
    fetcher: typeof fetch,
  ): Promise<Outcome> {
    const id = job.githubRunId!;
    const since = Date.parse(job.run.started_at ?? '') || Date.now();
    const deadline = since + (job.limits.max_runtime_min + QUEUE_GRACE_MIN) * 60_000;
    const steps = new Set<string>();
    let running = job.run.status === 'running';
    let failures = 0;
    for (;;) {
      if (this.#stopped) return { status: 'cancelled' };
      if (job.cancelled) {
        await api.cancel(repo, id);
        return { status: 'cancelled' };
      }
      try {
        const run = await api.getRun(repo, id);
        failures = 0;
        if (!running && (run.status === 'in_progress' || run.status === 'completed')) {
          running = true;
          this.#emit(job, { type: 'status', payload: { status: 'running' } });
        }
        const jobs = await api.listJobs(repo, id);
        this.#reportSteps(job, jobs, steps);
        if (run.status === 'completed') {
          return await this.#conclude(job, repo, api, fetcher, run.conclusion, jobs);
        }
      } catch (error) {
        if (!(error instanceof ProviderError)) throw error;
        // A lost token or run does not come back; network trouble and limits do.
        const fatal = ['unauthorized', 'forbidden', 'not_found'].includes(error.code);
        if (fatal && ++failures >= 3) throw error;
        this.#emit(job, { type: 'log', payload: { level: 'warn', message: error.message } });
      }
      if (Date.now() > deadline) {
        await api.cancel(repo, id).catch(() => {});
        this.#emit(job, systemLog('error', 'log.time_limit'));
        return { status: 'timed_out', exit_reason: 'Zeitlimit erreicht' };
      }
      await this.#sleep(job);
    }
  }

  /** One log line per finished step. */
  #reportSteps(job: Job, jobs: WorkflowJob[], seen: Set<string>): void {
    for (const part of jobs) {
      for (const step of part.steps ?? []) {
        const key = `${part.id}:${step.number}`;
        if (step.status !== 'completed' || seen.has(key)) continue;
        seen.add(key);
        if (step.conclusion === 'skipped') continue;
        const ok = step.conclusion === 'success';
        const name = `${part.name} › ${step.name}`;
        if (ok) this.#info(job, 'log.cloud_step_done', { step: name });
        else {
          const result = step.conclusion ?? 'unbekannt';
          this.#info(job, 'log.cloud_step', { step: name, result }, 'warn');
        }
      }
    }
  }

  async #conclude(
    job: Job,
    repo: ProjectRepo,
    api: ActionsApi,
    fetcher: typeof fetch,
    conclusion: string | null,
    jobs: WorkflowJob[],
  ): Promise<Outcome> {
    const report = await this.#report(job, repo, api, jobs);
    const { summary: raw = '', ...measured } = report ?? {};
    // It ends up in the pull request: no secrets.
    const summary = this.#ctx.redactor.redact(raw);
    const usage = Object.keys(measured).length > 0 ? measured : null;
    if (usage) this.#emit(job, { type: 'usage', payload: usage });
    if (summary) {
      this.#emit(job, { type: 'message', payload: { role: 'assistant', text: summary } });
    }
    if (conclusion !== 'success') {
      const status =
        conclusion === 'cancelled'
          ? 'cancelled'
          : conclusion === 'timed_out'
            ? 'timed_out'
            : 'failed';
      return {
        status,
        exit_reason: `GitHub Actions: ${conclusion ?? 'unbekannt'}`,
        result: summary ? { summary } : null,
        usage,
      };
    }
    const branch = job.branch!;
    const changes = await api.compare(repo, repo.default_branch, branch);
    if (!changes || changes.ahead_by === 0) {
      return {
        status: 'succeeded',
        result: { ...fallback(summary, { code: 'result.nothing_changed' }), no_changes: true },
        usage,
      };
    }
    const result: RunResult = {
      ...fallback(summary, { code: 'result.changes_on_branch', params: { branch } }),
      files_changed: (changes.files ?? []).map((f) => f.filename),
    };
    const ref = cardRef(job.project, job.card);
    const link = `${this.#ctx.config.publicUrl}/projects/${job.project.slug}/${ref}`;
    try {
      const pr = await createGithubProvider({ token: job.token!, fetcher }).openPullRequest(repo, {
        head: branch,
        base: repo.default_branch,
        title: `${ref}: ${job.card.title}`,
        body: `${result.summary}\n\nCloses ${ref}\n\n[Karte in Runlane](${link})`,
      });
      return { status: 'succeeded', result: { ...result, pr_url: pr.url }, usage };
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      const failed = systemLog('error', 'log.pr_open_failed', { branch, message: error.message });
      this.#emit(job, failed);
      return {
        status: 'failed',
        exit_reason: `Branch ${branch} ist gepusht, der Pull Request ließ sich nicht öffnen: ${error.message}`,
        result,
        usage,
      };
    }
  }

  /** The `RUNLANE_RESULT:` line (or `WERKBANK_RESULT:` of a workflow from before the rename) of the agent's job; missing if the job never got that far. */
  async #report(
    job: Job,
    repo: ProjectRepo,
    api: ActionsApi,
    jobs: WorkflowJob[],
  ): Promise<AgentReport | null> {
    const agent = jobs.find((j) => j.name === 'claude');
    if (!agent) return null;
    try {
      const log = await api.jobLog(repo, agent.id);
      const encoded = [...log.matchAll(/(?:RUNLANE|WERKBANK)_RESULT:([A-Za-z0-9+/]+=*)/g)].at(
        -1,
      )?.[1];
      return encoded ? parseReport(Buffer.from(encoded, 'base64').toString('utf8')) : null;
    } catch (error) {
      this.#info(job, 'log.cloud_result_unreadable', { message: (error as Error).message }, 'warn');
      return null;
    }
  }
}

/** The agent's summary, or Runlane's own words with their code. */
function fallback(summary: string, text: SystemText): Pick<RunResult, 'summary' | 'system_texts'> {
  if (summary) return { summary };
  const message = renderSystemText('de', text);
  return { summary: message, system_texts: [{ message, ...text }] };
}

const NUMBERS = [
  'cost_usd',
  'duration_ms',
  'input_tokens',
  'output_tokens',
  'cache_read_tokens',
  'cache_write_tokens',
] as const;

/** The log comes from a run the agent worked in: take only what has the right shape. */
export function parseReport(text: string): AgentReport | null {
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
  const report: AgentReport = {};
  if (typeof data?.summary === 'string') report.summary = data.summary.slice(0, 6000);
  for (const key of NUMBERS) {
    const value = data?.[key];
    if (typeof value !== 'number' || !(value >= 0)) continue;
    report[key] = key === 'cost_usd' ? value : Math.round(value);
  }
  return report;
}

const runners = new WeakMap<AppContext, CloudRunner>();

export function cloudRunner(ctx: AppContext): CloudRunner {
  let runner = runners.get(ctx);
  if (!runner) runners.set(ctx, (runner = new CloudRunner(ctx)));
  return runner;
}
