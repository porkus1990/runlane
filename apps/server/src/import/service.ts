/**
 * Project import (PLAN 10.1). The state of an import is one `jobs` row of type `import`. Analyses
 * are read-only agent runs that are not tied to a card: the service hands them to runners with the
 * protocol's `assign` message and receives their reports like the run service does (the module
 * `import.ts` puts it in front of the run service).
 */
import type { ErrLog } from '../log.ts';
import { createRepositories, newId, sortKeyBetween } from '@runlane/db';
import { buildGroupingPrompt, buildImportPrompt } from '@runlane/prompts';
import { createGithubProvider, ProviderError, type GitProvider } from '@runlane/providers';
import { READ_ONLY_CAPABILITY, READ_ONLY_FIELD } from '@runlane/runner-core';
import { LEGACY_RESTRICT_KEY, RESTRICT_KEY } from '@runlane/runner-core/mcp';
import type {
  Actor,
  Card,
  Job,
  Project,
  ProjectRepo,
  Run,
  Runner,
  RunUsage,
} from '@runlane/shared';
import { z } from 'zod';
import { createCard } from '../board/cards.ts';
import type { AppContext } from '../context.ts';
import { AppError, notFound } from '../errors.ts';
import { gitService } from '../git/service.ts';
import type { Assignment, RunEventMessage, RunFinishedMessage } from '../runners/dispatcher.ts';
import { runnerHub } from '../runners/hub.ts';
import { ACTIVE_STATUSES } from '../runs/service.ts';
import { automationState, dayKey } from '../runs/settings.ts';
import { buildPreview, extractJson, normalize, parseProposal } from './proposal.ts';
import {
  clusterByName,
  folderRepo,
  githubKey,
  mirrorOwner,
  parseGithubRepo,
  toGroups,
} from './sources.ts';
import type { GroupPreview, ImportGroup, ImportRepo, ImportState, ImportTask } from './types.ts';

export const IMPORT_JOB = 'import';
/** Executors that are known to honour read-only runs. */
export const READ_ONLY_EXECUTORS = ['claude-code', 'fake'];
/** A small model is enough to read a repository (PLAN 10.1 step 3). */
const SMALL_MODELS: Record<string, string> = { 'claude-code': 'haiku' };
const LIMITS = {
  analysis: { max_runtime_min: 15, max_cost_usd: 1 },
  grouping: { max_runtime_min: 5, max_cost_usd: 0.5 },
};
const MAX_ISSUES = 50;
const KEEP_APPLIED_MS = 7 * 24 * 3_600_000;

export const repoInputSchema = z.object({
  provider: z.enum(['github', 'local']),
  owner: z.string().max(100).default(''),
  name: z.string().min(1).max(100),
  description: z.string().max(2000).default(''),
  language: z.string().nullable().default(null),
  default_branch: z.string().min(1).max(255).default('main'),
  connection_id: z.string().nullable().default(null),
  local_path: z.string().max(1000).nullable().default(null),
  runner_id: z.string().nullable().default(null),
});

export const groupsSchema = z.object({
  groups: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(100),
        repo_keys: z.array(z.string()).min(1),
      }),
    )
    .min(1),
});

export const agentSchema = z.object({
  executor: z.string().default('claude-code'),
  model: z.string().max(100).optional(),
  /** Notes of the owner for the agent. */
  hint: z.string().max(20_000).default(''),
});

export const applySchema = z.object({
  link_issues: z.boolean().default(true),
  groups: z
    .array(
      z.object({
        id: z.string(),
        name: z.string().trim().min(1).max(100),
        slug: z
          .string()
          .regex(/^[a-z][a-z0-9-]*$/)
          .max(40),
        /** New names of the proposed columns, in their order. */
        columns: z.array(z.string().trim().min(1).max(80)).optional(),
        cards: z.array(z.string()).default([]),
        /** Kinds the owner changed in the preview, by card key. */
        kinds: z.record(z.string(), z.enum(['code', 'research', 'action'])).default({}),
        /** Titles the owner changed, by card key; the original moves into the description. */
        titles: z.record(z.string(), z.string().trim().min(1).max(300)).default({}),
        rules: z.string().max(20_000).default(''),
        /** Shell commands run by the runner: only set if the owner confirmed them. */
        test_command: z.string().trim().max(500).nullable().default(null),
        setup_command: z.string().trim().max(500).nullable().default(null),
      }),
    )
    .min(1),
});

const groupingSchema = z.object({
  groups: z.array(z.object({ name: z.string().min(1), repos: z.array(z.string()) })),
});

export interface ImportView extends ImportState {
  id: string;
  created_at: string;
  /** Without the prompts, which can be long. */
  tasks: ImportTask[];
  previews: GroupPreview[];
  /** Queued tasks, but no connected runner can take them. */
  waiting_for_runner: boolean;
}

type ProviderFactory = (token: string) => GitProvider;

export class ImportService {
  #ctx: AppContext;
  #factory: ProviderFactory = (token) => createGithubProvider({ token });
  log: ErrLog = () => {};

  constructor(ctx: AppContext) {
    this.#ctx = ctx;
  }

  setProviderFactory(factory: ProviderFactory): void {
    this.#factory = factory;
  }

  provider(connectionId: string, actor: Actor, purpose: string): GitProvider {
    if (this.#ctx.connections.get(connectionId).type !== 'github') {
      throw new AppError(400, 'import.not_github', 'Die Verbindung ist keine GitHub-Verbindung.');
    }
    return this.#factory(this.#ctx.connections.getSecret(connectionId, { actor, purpose }));
  }

  // Sources

  async listRepos(connectionId: string, actor: Actor) {
    const provider = this.provider(connectionId, actor, 'import.list');
    const found = await providerCall(() => provider.listRepos({ includeArchived: true }));
    return found.map((info) => ({
      repo: this.#githubRepo(info, connectionId),
      archived: info.archived,
      pushed_at: info.pushed_at,
      imported: this.#projectOf(this.#githubRepo(info, connectionId))?.name ?? null,
    }));
  }

  /** A text with one `owner/name` or GitHub address per line (or separated by commas/blanks). */
  async resolve(connectionId: string, input: string, actor: Actor) {
    const provider = this.provider(connectionId, actor, 'import.resolve');
    const entries = [...new Set(input.split(/[\s,;]+/).filter(Boolean))];
    if (entries.length > 100) {
      throw new AppError(400, 'import.too_many', 'Höchstens 100 Repositories auf einmal.');
    }
    const repos: ImportRepo[] = [];
    const errors: { entry: string; reason: 'unsupported' | 'not_found' }[] = [];
    for (const entry of entries) {
      const name = parseGithubRepo(entry);
      if (!name) {
        errors.push({ entry: withoutUserInfo(entry), reason: 'unsupported' });
        continue;
      }
      try {
        const info = await providerCall(() => provider.getRepo(name.owner, name.name), true);
        const repo = this.#githubRepo(info, connectionId);
        if (!repos.some((r) => r.key === repo.key)) repos.push(repo);
      } catch (error) {
        if (!(error instanceof ProviderError && error.code === 'not_found')) throw error;
        errors.push({ entry: withoutUserInfo(entry), reason: 'not_found' });
      }
    }
    return { repos, errors };
  }

  /** Repositories below the projects root of a runner. */
  async scan(runnerId: string) {
    const result = await runnerHub(this.#ctx).scan(runnerId);
    if (!result) {
      throw new AppError(409, 'import.runner_offline', 'Der Runner antwortet nicht.');
    }
    if (result.error === 'not_configured') {
      throw new AppError(
        409,
        'import.no_root',
        'Auf dem Runner ist kein Projektordner eingestellt (RUNLANE_PROJECTS_ROOT).',
      );
    }
    if (result.error) throw new AppError(409, 'import.scan_failed', result.error);
    return {
      root: result.root,
      repos: result.repos.map((found) => {
        const repo = folderRepo(found, runnerId);
        return {
          repo,
          pushed_at: found.last_commit_at,
          imported: this.#projectOf(repo)?.name ?? null,
        };
      }),
    };
  }

  // Imports

  list() {
    return this.#jobs().map((job) => {
      const state = read(job);
      return {
        id: job.id,
        created_at: job.created_at,
        names: state.groups.map((g) => g.name),
        done: state.groups.every((g) => state.applied[g.id]),
      };
    });
  }

  create(input: z.output<typeof repoInputSchema>[]): ImportView {
    const repos = new Map<string, ImportRepo>();
    for (const value of input) {
      const repo = this.#checkRepo(value);
      repos.set(repo.key, repo);
    }
    for (const job of this.#jobs()) {
      const state = read(job);
      const done = state.groups.every((g) => state.applied[g.id]);
      if (done && Date.now() - Date.parse(job.updated_at) > KEEP_APPLIED_MS) {
        this.#ctx.repos.jobs.delete(job.id);
      }
    }
    const state: ImportState = { repos: [...repos.values()], groups: [], tasks: [], applied: {} };
    state.groups = this.#group(clusterByName(state.repos));
    const job = this.#ctx.repos.jobs.create({
      type: IMPORT_JOB,
      payload: state as unknown as Job['payload'],
      run_at: new Date().toISOString(),
    });
    return this.view(job.id);
  }

  view(id: string): ImportView {
    const job = this.#job(id);
    const state = read(job);
    const queued = state.tasks.filter((t) => t.status === 'queued');
    const hub = runnerHub(this.#ctx);
    const runners = this.#ctx.repos.runners.list().filter((r) => hub.isConnected(r.id));
    return {
      ...state,
      id: job.id,
      created_at: job.created_at,
      tasks: state.tasks.map((task) => ({ ...task, prompt: '' })),
      previews: state.groups.map((group) => buildPreview(state, group, this.#existing(group))),
      waiting_for_runner: queued.some(
        (task) => !runners.some((runner) => this.#fits(runner, task, state)),
      ),
    };
  }

  /** The owner's own grouping replaces the proposal. */
  regroup(id: string, input: z.output<typeof groupsSchema>): ImportView {
    const job = this.#job(id);
    const state = read(job);
    this.#assertOpen(state);
    const keys = input.groups.flatMap((g) => g.repo_keys);
    const unique = new Set(keys);
    if (unique.size !== keys.length || keys.some((k) => !state.repos.some((r) => r.key === k))) {
      throw new AppError(400, 'import.invalid_groups', 'Ungültige Gruppierung.');
    }
    state.groups = this.#group(
      input.groups.map((g) => ({
        name: g.name,
        repos: g.repo_keys.map((key) => state.repos.find((r) => r.key === key)!),
      })),
    );
    // Repositories left out of every group are dropped from the import.
    state.repos = state.repos.filter((r) => unique.has(r.key));
    this.#cancel(state.tasks.filter((t) => t.repo_key && !unique.has(t.repo_key)));
    state.tasks = state.tasks.filter((t) => !t.repo_key || unique.has(t.repo_key));
    this.#save(job.id, state);
    return this.view(id);
  }

  /** Queues an agent that proposes the grouping. */
  suggestGroups(id: string, agent: z.output<typeof agentSchema>): ImportView {
    const job = this.#job(id);
    const state = read(job);
    this.#assertOpen(state);
    if (state.tasks.some((t) => t.status === 'queued' || t.status === 'running')) {
      throw new AppError(409, 'import.busy', 'Es läuft schon eine Analyse.');
    }
    const prompt = buildGroupingPrompt({
      repos: state.repos.map((r) => ({
        key: r.key,
        description: r.description,
        language: r.language,
      })),
      hint: agent.hint,
    });
    state.tasks = state.tasks.filter((t) => t.kind !== 'grouping');
    state.tasks.push(this.#task('grouping', null, agent, prompt));
    this.#save(job.id, state);
    runnerHub(this.#ctx).wake();
    return this.view(id);
  }

  /** One analysis per repository; finished ones are kept, the others start over. */
  async analyze(
    id: string,
    agent: z.output<typeof agentSchema>,
    actor: Actor,
  ): Promise<ImportView> {
    this.#assertExecutor(agent.executor);
    const before = read(this.#job(id));
    this.#assertOpen(before);
    const wanted = before.repos.filter(
      (repo) =>
        !before.tasks.some(
          (t) => t.repo_key === repo.key && ['done', 'running', 'queued'].includes(t.status),
        ),
    );
    // Issues and pull requests are fetched here: the read-only agent has no access to the host.
    const providers = new Map<string, GitProvider>();
    const tasks: ImportTask[] = [];
    for (const repo of wanted) {
      const group = before.groups.find((g) => g.repo_keys.includes(repo.key))!;
      const host = await this.#hostInfo(repo, providers, actor);
      const prompt = this.#ctx.redactor.redact(
        buildImportPrompt({
          repo: repo.provider === 'github' ? `${repo.owner}/${repo.name}` : repo.name,
          description: repo.description,
          issues: host.issues,
          pulls: host.pulls,
          existing: this.#existingCards(group).map((card) => ({
            title: card.title,
            source: String(card.external_ref?.['source'] ?? ''),
          })),
          hint: agent.hint,
        }),
      );
      const task = this.#task('analysis', repo.key, agent, prompt);
      task.issues = host.issues.map(({ number, url }) => ({ number, url }));
      task.warnings = host.warnings;
      tasks.push(task);
    }
    // The import may have changed while the host answered.
    const job = this.#job(id);
    const state = read(job);
    for (const task of tasks) {
      if (!state.repos.some((r) => r.key === task.repo_key)) continue;
      const running = state.tasks.some(
        (t) => t.repo_key === task.repo_key && ['done', 'running', 'queued'].includes(t.status),
      );
      if (running) continue;
      state.tasks = state.tasks.filter((t) => t.repo_key !== task.repo_key);
      state.tasks.push(task);
    }
    this.#save(job.id, state);
    runnerHub(this.#ctx).wake();
    return this.view(id);
  }

  discard(id: string): void {
    const job = this.#job(id);
    this.#cancel(read(job).tasks);
    this.#ctx.repos.jobs.delete(job.id);
    this.#publish(id);
  }

  /** Creates projects, columns and cards of the selected groups (PLAN 10.1 step 5). */
  apply(id: string, input: z.output<typeof applySchema>, actor: Actor): ImportView {
    const job = this.#job(id);
    const state = read(job);
    const { projects } = this.#ctx.repos;
    const slugs = new Set<string>();
    // Check everything first, so that a mistake in one group creates nothing.
    const selected = input.groups.map((choice) => {
      const group = state.groups.find((g) => g.id === choice.id);
      if (!group) throw new AppError(400, 'import.invalid_groups', 'Ungültige Gruppierung.');
      if (state.applied[group.id]) {
        throw new AppError(409, 'import.already_applied', 'Schon übernommen.');
      }
      const busy = state.tasks.some(
        (t) =>
          t.repo_key &&
          group.repo_keys.includes(t.repo_key) &&
          (t.status === 'queued' || t.status === 'running'),
      );
      if (busy) throw new AppError(409, 'import.busy', 'Es läuft schon eine Analyse.');
      const project = group.project_id ? projects.get(group.project_id) : undefined;
      if (group.project_id && !project) {
        throw new AppError(409, 'import.project_gone', 'Das Projekt gibt es nicht mehr.');
      }
      if (!project) {
        if (slugs.has(choice.slug) || projects.findBySlug(choice.slug)) {
          throw new AppError(409, 'board.slug_taken', 'Dieses Kürzel wird schon verwendet.');
        }
        slugs.add(choice.slug);
      }
      const preview = buildPreview(state, group, this.#existing(group));
      return { group, choice, project, preview };
    });

    for (const { group, choice, project: known, preview } of selected) {
      const repos = group.repo_keys.map((key) => state.repos.find((r) => r.key === key)!);
      const project = known ?? this.#createProject(choice, preview, repos, actor);
      this.#addRepos(project, repos);
      this.#createCards(project, preview, choice, input.link_issues, actor);
      this.#ctx.events.publish({
        type: known ? 'project.updated' : 'project.created',
        project_id: project.id,
        data: { project: projects.get(project.id) },
      });
      state.applied[group.id] = project.slug;
      this.#save(job.id, state);
    }
    return this.view(id);
  }

  // Dispatcher side

  owns(taskId: string): boolean {
    return this.#find(taskId) !== null;
  }

  /** The next queued task this runner can take. */
  claim(runner: Runner): Assignment | null {
    if (runner.kind === 'remote') {
      const token = runner.token_id && this.#ctx.repos.apiTokens.get(runner.token_id);
      if (
        !token ||
        token.project_id ||
        !token.scopes.includes('runner') ||
        (token.expires_at && Date.parse(token.expires_at) <= Date.now()) ||
        this.#ctx.config.team
      ) {
        return null;
      }
    }
    const jobs = this.#jobs().map((job) => ({ job, state: read(job) }));
    if (!jobs.some((j) => j.state.tasks.some((t) => t.status === 'queued'))) return null;
    const automation = automationState(this.#ctx);
    if (automation.paused || automation.budget_exhausted) return null;
    const budget = automation.daily_budget_usd;
    const spent = automation.spent_today_usd + this.#spentToday(jobs.map((j) => j.state));
    if (budget !== null && spent >= budget) return null;
    const active =
      this.#ctx.repos.runs.listByStatus(ACTIVE_STATUSES).length +
      jobs.flatMap((j) => j.state.tasks).filter((t) => t.status === 'running').length;
    if (active >= automation.max_parallel) return null;

    for (const { job, state } of jobs) {
      for (const task of state.tasks) {
        if (task.status !== 'queued' || !this.#fits(runner, task, state)) continue;
        Object.assign(task, {
          status: 'running',
          runner_id: runner.id,
          attempts: task.attempts + 1,
          started_at: new Date().toISOString(),
        });
        try {
          const assignment = this.#assignment(runner, task, state);
          this.#save(job.id, state);
          return assignment;
        } catch (error) {
          this.log(`Analyse ${task.id}`, error);
          task.status = 'failed';
          task.error = 'Das Zugangs-Token der Verbindung fehlt.';
          this.#save(job.id, state);
        }
      }
    }
    return null;
  }

  event(runnerId: string, { run_id, event }: RunEventMessage): void {
    this.#change(runnerId, run_id, (task) => {
      if (event.type === 'usage') this.#cost(task, event.payload);
      else if (event.type === 'log' && event.payload.level === 'error') {
        task.error = this.#ctx.redactor.redact(event.payload.message).slice(0, 1000);
      } else return false;
      return true;
    });
  }

  finished(runnerId: string, message: RunFinishedMessage): void {
    this.#change(runnerId, message.run_id, (task, state) => {
      if (message.usage) this.#cost(task, message.usage);
      if (task.status !== 'running') return true;
      try {
        if (message.status !== 'succeeded') {
          throw new Error(task.error ?? `Der Lauf endete mit „${message.exit_reason}“.`);
        }
        const answer = this.#ctx.redactor.redact(message.result?.summary ?? '');
        if (task.kind === 'grouping') this.#applyGrouping(state, answer);
        else task.proposal = parseProposal(answer);
        task.status = 'done';
        task.error = null;
      } catch (error) {
        task.status = 'failed';
        task.error = (error as Error).message.slice(0, 1000);
      }
      setImmediate(() => runnerHub(this.#ctx).wake());
      return true;
    });
  }

  /** Same rules as for runs: a task its runner no longer knows is queued again, once. */
  reconcile(runnerId: string, running: string[]): { cancel: string[] } {
    this.#lose(runnerId, new Set(running));
    const cancel = running.filter((id) => {
      const found = this.#find(id);
      return found && (found.task.status !== 'running' || found.task.runner_id !== runnerId);
    });
    return { cancel };
  }

  runnerLost(runnerId: string): void {
    this.#lose(runnerId, new Set());
  }

  // Internals

  #lose(runnerId: string, running: ReadonlySet<string>): void {
    for (const job of this.#jobs()) {
      const state = read(job);
      const lost = state.tasks.filter(
        (t) => t.status === 'running' && t.runner_id === runnerId && !running.has(t.id),
      );
      if (lost.length === 0) continue;
      for (const task of lost) {
        task.status = task.attempts < 2 ? 'queued' : 'failed';
        task.error = task.status === 'failed' ? 'Der Runner ging verloren.' : null;
        task.runner_id = null;
      }
      this.#save(job.id, state);
    }
  }

  #jobs(): Job[] {
    return this.#ctx.repos.jobs.listByType(IMPORT_JOB);
  }

  #job(id: string): Job {
    const job = this.#ctx.repos.jobs.get(id);
    if (job?.type !== IMPORT_JOB) throw notFound();
    return job;
  }

  #save(id: string, state: ImportState): void {
    this.#ctx.repos.jobs.update(id, { payload: state as unknown as Job['payload'] });
    this.#publish(id);
  }

  #publish(id: string): void {
    this.#ctx.events.publish({ type: 'import.updated', project_id: null, data: { id } });
  }

  #find(taskId: string): { job: Job; state: ImportState; task: ImportTask } | null {
    for (const job of this.#jobs()) {
      const state = read(job);
      const task = state.tasks.find((t) => t.id === taskId);
      if (task) return { job, state, task };
    }
    return null;
  }

  #change(
    runnerId: string,
    taskId: string,
    change: (task: ImportTask, state: ImportState) => boolean,
  ): void {
    const found = this.#find(taskId);
    if (!found || found.task.runner_id !== runnerId) return;
    if (change(found.task, found.state)) this.#save(found.job.id, found.state);
  }

  #cost(task: ImportTask, usage: RunUsage): void {
    task.cost_usd = Math.max(task.cost_usd, usage.cost_usd ?? 0);
  }

  #spentToday(states: ImportState[]): number {
    const zone = this.#ctx.repos.settings.getValue('timezone');
    const today = dayKey(new Date(), zone);
    return states
      .flatMap((s) => s.tasks)
      .filter((t) => t.started_at && dayKey(new Date(t.started_at), zone) === today)
      .reduce((sum, t) => sum + t.cost_usd, 0);
  }

  #assertExecutor(executor: string): void {
    if (!READ_ONLY_EXECUTORS.includes(executor)) {
      throw new AppError(400, 'import.executor', 'Dieser Agent kann nicht nur lesend arbeiten.');
    }
  }

  #task(
    kind: ImportTask['kind'],
    repo_key: string | null,
    agent: z.output<typeof agentSchema>,
    prompt: string,
  ): ImportTask {
    this.#assertExecutor(agent.executor);
    const model = agent.model && agent.model !== 'auto' ? agent.model : null;
    return {
      id: newId(),
      kind,
      repo_key,
      status: 'queued',
      runner_id: null,
      executor: agent.executor,
      model: model ?? SMALL_MODELS[agent.executor] ?? null,
      prompt,
      attempts: 0,
      error: null,
      cost_usd: 0,
      started_at: null,
      warnings: [],
      issues: [],
      proposal: null,
    };
  }

  /** Stops the runner's work on these tasks. */
  #cancel(tasks: ImportTask[]): void {
    for (const task of tasks) {
      if (task.status === 'running') runnerHub(this.#ctx).cancel(task.id);
    }
  }

  #fits(runner: Runner, task: ImportTask, state: ImportState): boolean {
    const { executors, tools } = runner.capabilities;
    if (!executors.includes(task.executor) || !tools.includes(READ_ONLY_CAPABILITY)) return false;
    const repo = state.repos.find((r) => r.key === task.repo_key);
    // Folders live on one runner.
    if (repo?.runner_id) return repo.runner_id === runner.id;
    const wanted = this.#ctx.repos.settings.getValue('default_runner');
    return !wanted || wanted === runner.id || wanted === runner.name;
  }

  /** A run that exists only on the wire; `card.fields` makes it read-only. */
  #assignment(runner: Runner, task: ImportTask, state: ImportState): Assignment {
    const now = new Date().toISOString();
    const base = { created_at: now, updated_at: now };
    const source = state.repos.find((r) => r.key === task.repo_key);
    const projectId = newId();
    const project: Project = {
      ...base,
      id: projectId,
      slug: `imp-${task.id.toLowerCase()}`,
      name: 'Import',
      description: '',
      icon: null,
      color: null,
      archived: false,
      defaults: {},
      rules: '',
      sort: 'a0',
      next_card_number: 2,
    };
    const card: Card = {
      ...base,
      id: newId(),
      project_id: projectId,
      column_id: newId(),
      number: 1,
      title: 'Analyse',
      body: '',
      kind: 'research',
      custom_kind: null,
      fields: { [READ_ONLY_FIELD]: true },
      priority: 'mittel',
      labels: [],
      assignee: null,
      agent_config: {},
      acceptance: '',
      depends_on: [],
      schedule: null,
      due_at: null,
      sort: 'a0',
      external_ref: null,
      branch: null,
      pr: null,
      archived: false,
    };
    const repo: ProjectRepo | null = source
      ? {
          ...base,
          id: newId(),
          project_id: projectId,
          connection_id: source.connection_id,
          provider: source.provider,
          owner: mirrorOwner(source),
          name: source.name,
          default_branch: source.default_branch,
          local_path: source.local_path,
          runner_paths: {},
          primary: true,
        }
      : null;
    const run: Run = {
      ...base,
      id: task.id,
      card_id: card.id,
      attempt: 1,
      status: 'claimed',
      runner_id: runner.id,
      executor: task.executor,
      model: task.model,
      prompt: task.prompt,
      workdir: null,
      branch: null,
      started_at: null,
      finished_at: null,
      exit_reason: null,
      usage: null,
      result: null,
      session_ref: null,
      parent_run_id: null,
    };
    const secrets = repo ? gitService(this.#ctx).runSecrets(repo, task.id) : {};
    return {
      run,
      card,
      project,
      repo,
      prompt: task.prompt,
      mcp_config: { [RESTRICT_KEY]: 'no_shell', [LEGACY_RESTRICT_KEY]: 'no_shell', mcpServers: {} },
      secrets,
      limits: LIMITS[task.kind],
    };
  }

  async #hostInfo(repo: ImportRepo, providers: Map<string, GitProvider>, actor: Actor) {
    const none = {
      issues: [] as {
        number: number;
        url: string;
        title: string;
        body: string;
        labels: string[];
      }[],
      pulls: [] as { number: number; title: string }[],
      warnings: [] as string[],
    };
    if (repo.provider !== 'github') return none;
    const all = this.#ctx.repos.connections.listByType('github');
    const connectionId = repo.connection_id ?? (all.length === 1 ? all[0]!.id : null);
    if (!connectionId) {
      return { ...none, warnings: ['Ohne GitHub-Verbindung wurden keine Issues gelesen.'] };
    }
    try {
      let provider = providers.get(connectionId);
      if (!provider) {
        provider = this.provider(connectionId, actor, 'import.issues');
        providers.set(connectionId, provider);
      }
      const issues = (await provider.listIssues(repo, { state: 'open' })).slice(0, MAX_ISSUES);
      const pulls = (await provider.listOpenPullRequests?.(repo))?.slice(0, MAX_ISSUES) ?? [];
      return {
        ...none,
        issues: issues.map((i) => ({ ...i, body: i.body.slice(0, 500) })),
        pulls,
      };
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      return { ...none, warnings: [`Issues nicht gelesen: ${error.message}`] };
    }
  }

  #applyGrouping(state: ImportState, answer: string): void {
    const parsed = groupingSchema.safeParse(extractJson(answer));
    if (!parsed.success) throw new Error('Die Antwort ist kein Gruppierungsvorschlag.');
    const left = new Map(state.repos.map((r) => [r.key, r]));
    const clusters = parsed.data.groups.flatMap((group) => {
      const repos = group.repos.flatMap((key) => {
        const repo = left.get(key);
        left.delete(key);
        return repo ? [repo] : [];
      });
      return repos.length ? [{ name: group.name.slice(0, 100), repos }] : [];
    });
    for (const repo of left.values()) clusters.push({ name: repo.name, repos: [repo] });
    state.groups = this.#group(clusters);
  }

  #group(clusters: { name: string; repos: ImportRepo[] }[]): ImportGroup[] {
    return toGroups(clusters, {
      projectOf: (repo) => this.#projectOf(repo),
      takenSlugs: new Set(this.#ctx.repos.projects.list().map((p) => p.slug)),
      newId,
    });
  }

  #assertOpen(state: ImportState): void {
    if (Object.keys(state.applied).length > 0) {
      throw new AppError(409, 'import.already_applied', 'Schon übernommen.');
    }
  }

  #githubRepo(info: Awaited<ReturnType<GitProvider['getRepo']>>, connectionId: string): ImportRepo {
    return {
      key: githubKey(info.owner, info.name),
      provider: 'github',
      owner: info.owner,
      name: info.name,
      description: info.description,
      language: info.language,
      default_branch: info.default_branch,
      connection_id: connectionId,
      local_path: null,
      runner_id: null,
    };
  }

  /** Checks a repository sent by the client and derives its key. */
  #checkRepo(value: z.output<typeof repoInputSchema>): ImportRepo {
    const invalid = () => new AppError(400, 'import.invalid_repo', 'Ungültiges Repository.');
    if (value.connection_id && !this.#ctx.repos.connections.get(value.connection_id)) {
      throw new AppError(400, 'board.unknown_connection', 'Diese Verbindung gibt es nicht.');
    }
    if (value.runner_id && !this.#ctx.repos.runners.get(value.runner_id)) throw invalid();
    if (!value.local_path !== !value.runner_id) throw invalid();
    if (value.provider === 'github') {
      const name = parseGithubRepo(`${value.owner}/${value.name}`);
      if (!name) throw invalid();
      return { ...value, ...name, key: githubKey(name.owner, name.name) };
    }
    if (!value.local_path) throw invalid();
    return { ...value, owner: '', key: `local:${value.runner_id}:${value.local_path}` };
  }

  /** The active project that already has this repository. */
  #projectOf(repo: ImportRepo): Project | null {
    for (const project of this.#ctx.repos.projects.listSorted()) {
      if (project.archived) continue;
      const found = this.#ctx.repos.projectRepos
        .listByProject(project.id)
        .some((r) => sameRepo(r, repo));
      if (found) return project;
    }
    return null;
  }

  #existingCards(group: ImportGroup): Card[] {
    if (!group.project_id) return [];
    const { cards } = this.#ctx.repos;
    return [
      ...cards.listByProject(group.project_id),
      ...cards.listByProject(group.project_id, { archived: true }),
    ];
  }

  #existing(group: ImportGroup) {
    const cards = this.#existingCards(group);
    return {
      refs: new Set(cards.flatMap((c) => (c.external_ref ? [c.external_ref.id] : []))),
      titles: new Set(cards.map((c) => normalize(c.title))),
    };
  }

  #createProject(
    choice: z.output<typeof applySchema>['groups'][number],
    preview: GroupPreview,
    repos: ImportRepo[],
    actor: Actor,
  ): Project {
    const runners = repos.map((r) => r.runner_id && this.#ctx.repos.runners.get(r.runner_id));
    // A project whose folders live on a remote runner runs there.
    const remote = runners.find((r) => r && r.kind !== 'embedded');
    return this.#ctx.db.transaction((tx) => {
      const inTx = createRepositories(tx);
      const last = inTx.projects.listSorted().at(-1);
      const project = inTx.projects.create({
        slug: choice.slug,
        name: choice.name,
        description: preview.summary.slice(0, 500),
        rules: this.#ctx.redactor.redact(choice.rules),
        defaults: {
          ...(choice.test_command ? { test_command: choice.test_command } : {}),
          ...(choice.setup_command ? { setup_command: choice.setup_command } : {}),
          ...(remote ? { runner: remote.id } : {}),
        },
        sort: sortKeyBetween(last?.sort ?? null, null),
      });
      let sort: string | null = null;
      preview.columns.forEach((column, index) => {
        sort = sortKeyBetween(sort, null);
        inTx.columns.create({
          project_id: project.id,
          name: choice.columns?.[index] ?? column.name,
          role: column.role,
          // Only the standard trigger; automation is never taken from the analysis.
          trigger:
            column.role === 'running' ? { on_enter: 'start_run', require_ready: true } : null,
          sort,
        });
      });
      inTx.auditLog.create({
        actor,
        action: 'project.imported',
        target: project.id,
        details: { repos: repos.map((r) => r.key) },
      });
      return project;
    });
  }

  #addRepos(project: Project, repos: ImportRepo[]): void {
    const { projectRepos, runners } = this.#ctx.repos;
    const present = projectRepos.listByProject(project.id);
    let primary = present.some((r) => r.primary);
    for (const repo of repos) {
      if (present.some((r) => sameRepo(r, repo))) continue;
      const runner = repo.runner_id ? runners.get(repo.runner_id) : undefined;
      const local = runner?.kind === 'embedded';
      projectRepos.create({
        project_id: project.id,
        connection_id: repo.connection_id,
        provider: repo.provider,
        owner: repo.owner,
        name: repo.name,
        default_branch: repo.default_branch,
        local_path: local ? repo.local_path : null,
        runner_paths: runner && !local && repo.local_path ? { [runner.id]: repo.local_path } : {},
        primary: !primary,
      });
      primary = true;
    }
  }

  #createCards(
    project: Project,
    preview: GroupPreview,
    choice: z.output<typeof applySchema>['groups'][number],
    linkIssues: boolean,
    actor: Actor,
  ): void {
    const columns = this.#ctx.repos.columns.listByProject(project.id);
    // Never into a column that would start runs right away.
    const quiet = columns.filter((c) => c.trigger?.on_enter !== 'start_run');
    const column = quiet.find((c) => c.role === 'backlog') ?? quiet[0];
    const wanted = new Set(choice.cards);
    const cards = preview.cards.filter((c) => wanted.has(c.key));
    if (cards.length > 0 && !column) {
      throw new AppError(409, 'import.no_column', 'Das Board hat keine Spalte für neue Karten.');
    }
    for (const proposed of cards) {
      const title = choice.titles[proposed.key] ?? proposed.title;
      const body = [
        title !== proposed.title && `Originaltitel: ${proposed.title}`,
        proposed.body.trim(),
        `Quelle: ${proposed.source}`,
        proposed.evidence.trim() && `> ${proposed.evidence.trim().replace(/\n/g, '\n> ')}`,
      ]
        .filter(Boolean)
        .join('\n\n');
      const card = createCard(
        this.#ctx,
        project,
        {
          column_id: column!.id,
          title,
          body,
          kind: choice.kinds[proposed.key] ?? proposed.kind,
          priority: proposed.priority,
          labels: proposed.labels,
        },
        actor,
      );
      const issue = linkIssues ? proposed.issue : null;
      this.#ctx.repos.cards.update(card.id, {
        external_ref: {
          provider: issue ? 'github' : 'import',
          type: issue ? 'issue' : 'source',
          id: proposed.key,
          source: proposed.source,
          ...(issue ? { url: issue.url } : {}),
        },
      });
    }
  }
}

const read = (job: Job): ImportState => job.payload as unknown as ImportState;

/** The same repository: same GitHub name, or the same folder. */
function sameRepo(known: ProjectRepo, repo: ImportRepo): boolean {
  if (repo.provider === 'github') {
    return known.provider === 'github' && githubKey(known.owner, known.name) === repo.key;
  }
  if (known.provider !== 'local') return false;
  return (
    known.local_path === repo.local_path ||
    (repo.runner_id !== null && known.runner_paths[repo.runner_id] === repo.local_path)
  );
}

const withoutUserInfo = (entry: string) => entry.replace(/\/\/[^/@]*@/, '//').slice(0, 200);

/** Provider errors become API errors; `notFound` is passed on where the caller handles it. */
async function providerCall<T>(task: () => Promise<T>, keepNotFound = false): Promise<T> {
  try {
    return await task();
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    if (keepNotFound && error.code === 'not_found') throw error;
    throw new AppError(502, 'import.provider', error.message);
  }
}

const services = new WeakMap<AppContext, ImportService>();

export function importService(ctx: AppContext): ImportService {
  let service = services.get(ctx);
  if (!service) services.set(ctx, (service = new ImportService(ctx)));
  return service;
}
