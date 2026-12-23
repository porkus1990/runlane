/**
 * The runner (PLAN 3, 6.1): claims runs, prepares their workspace, drives an executor and reports
 * back. The same class serves as remote runner (WebSocket) and embedded runner (in-process).
 *
 * Everything a run reports is kept until the server acknowledges it and is sent again after a
 * reconnect, so a dropped connection loses neither events nor results.
 */
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  createRedactor,
  executionProfileOf,
  RUNNER_PROTOCOL_VERSION,
  type Redactor,
  type RunEventData,
  type RunnerLimits,
} from '@werkbank/shared';
import { CLEANUP_INTERVAL_MS, removeEmptyRunDirs, removeIfEmpty, worktreeDays } from './cleanup.ts';
import { assertRequiredTools, checkWorkspace } from './preflight.ts';
import { detectCapabilities, READ_ONLY_FIELD } from './capabilities.ts';
import { agentEnv, PUBLIC_RUN_VALUES } from './env.ts';
import {
  displayFrom,
  type Display,
  type Executor,
  type RunHandle,
  type RunOutcome,
} from './executor.ts';
import { AskWatch, ReportWatch, localMcpConfig, mcpSecrets, restrictionOf } from './mcp.ts';
import { newProjectOf } from './new-project.ts';
import { localExample } from './example.ts';
import { exec } from './process.ts';
import {
  HEARTBEAT_INTERVAL_MS,
  wireToRunnerSchema,
  type Message,
  type ReportedCapabilities,
  type WireToRunner,
  type WireToServer,
} from './protocol.ts';
import { builtinToolsFor } from './restricted.ts';
import { projectsRoot, recentCommits, scanRepos } from './scan.ts';
import { Semaphores } from './semaphores.ts';
import type { TerminalSink } from './terminal/control.ts';
import { createTerminalStream, type TerminalStream } from './terminal/stream.ts';
import { AuthError, type Connection } from './transport.ts';
import { RUNNER_VERSION } from './version.ts';
import { Worktrees, type Workspace } from './worktrees.ts';

export type Assignment = Message<WireToRunner, 'assign'>;
export type LogLevel = 'info' | 'warn' | 'error';

export interface RunnerOptions {
  /** Stop after the server acknowledges the first result, even across a reconnect. */
  onSingleRunComplete?: () => void;
  connect: () => Promise<Connection>;
  executors: Executor[];
  dataDir: string;
  limits: RunnerLimits;
  labels?: string[];
  /** Folder whose repositories can be imported; default `WERKBANK_PROJECTS_ROOT`. */
  projectsRoot?: string;
  /** Managed Linux runner: local repositories must resolve beneath this directory. */
  localRepoRoot?: string;
  /** Where runs are visible; default is `WERKBANK_DISPLAY`, else without a terminal. */
  display?: Display;
  version?: string;
  /** Age in days after which unused worktrees are removed; default `WERKBANK_WORKTREE_DAYS`. */
  worktreeDays?: number;
  cleanupIntervalMs?: number;
  log?: (level: LogLevel, message: string) => void;
  heartbeatMs?: number;
  reconnectMinMs?: number;
  reconnectMaxMs?: number;
  /** How long a cancelled executor may take before the run is reported anyway. */
  cancelGraceMs?: number;
  /**
   * Runs after the executor, still inside the run; AP 2.5 uses it for tests, push and PR. It gets
   * the outcome and returns the one to report.
   */
  afterRun?: (input: {
    assignment: Assignment;
    workspace: Workspace | null;
    outcome: RunOutcome;
    emit: (event: RunEventData) => void;
    signal: AbortSignal;
    repositoryToken?: (capability: 'fetch' | 'inspect' | 'push' | 'pull') => Promise<string>;
  }) => Promise<RunOutcome>;
  /** The server rejected the runner for good (token, protocol version, replaced). */
  onFatal?: (message: string) => void;
}

type Ref = number | 'workspace' | 'finished';
type StopReason = 'cancelled' | 'timed_out' | 'budget_exceeded' | 'runner_stopped';

interface ActiveRun {
  id: string;
  cardId: string;
  seq: number;
  done: boolean;
  outbox: Map<Ref, string>;
  abort: AbortController;
  stopReason: StopReason | null;
  handle: RunHandle | null;
  /** Web terminal, if the run has one. */
  terminal: { stream: TerminalStream; held: boolean } | null;
  inputs: string[];
  redactor: Redactor;
  asked: AskWatch;
  reported: ReportWatch;
  finished: Promise<void>;
}

const MAX_TEXT = 32 * 1024;
const SETUP_TIMEOUT_MS = 15 * 60_000;

/** Keeps single events small enough for the transport and the database. */
function truncate<T>(value: T): T {
  if (typeof value === 'string') {
    return (value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT)} …[gekürzt]` : value) as T;
  }
  if (Array.isArray(value)) return value.map(truncate) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, truncate(v)])) as T;
  }
  return value;
}

export class RunnerAgent {
  readonly resources: Semaphores;
  readonly worktrees: Worktrees;
  runnerId: string | null = null;

  #options: RunnerOptions;
  #dataDir: string;
  #runs = new Map<string, ActiveRun>();
  #capabilities: ReportedCapabilities | null = null;
  #connection: Connection | null = null;
  #welcomed = false;
  #claimPending = false;
  #stopped = false;
  #exampleRunning = false;
  #heartbeat: NodeJS.Timeout | null = null;
  #reconnect: NodeJS.Timeout | null = null;
  #delay = 0;
  #cleanupTimer: NodeJS.Timeout | null = null;
  #cleaning: Promise<void> | null = null;

  constructor(options: RunnerOptions) {
    this.#options = options;
    this.#dataDir = resolve(options.dataDir);
    this.resources = new Semaphores(options.limits.resources);
    this.worktrees = new Worktrees(this.#dataDir, options.localRepoRoot);
  }

  /** Detects the executors and starts connecting; returns without waiting for the server. */
  async start(): Promise<void> {
    await mkdir(this.#dataDir, { recursive: true, mode: 0o700 });
    this.#capabilities = await detectCapabilities(
      this.#options.executors,
      this.#options.labels ?? [],
    );
    void this.#connect();
    void this.cleanup();
    this.#cleanupTimer = setInterval(
      () => void this.cleanup(),
      this.#options.cleanupIntervalMs ?? CLEANUP_INTERVAL_MS,
    );
    this.#cleanupTimer.unref();
  }

  /** Removes old worktrees and empty run folders; runs at start and then periodically. */
  cleanup(): Promise<void> {
    return (this.#cleaning ??= this.#cleanup()
      .catch((error: Error) => this.#log('warn', `Aufräumen fehlgeschlagen: ${error.message}`))
      .finally(() => (this.#cleaning = null)));
  }

  async #cleanup(): Promise<void> {
    const days = this.#options.worktreeDays ?? worktreeDays(process.env.WERKBANK_WORKTREE_DAYS);
    if (days > 0) {
      const removed = await this.worktrees.removeStale(
        Date.now() - days * 24 * 60 * 60_000,
        (path, error) => this.#log('warn', `Nicht aufgeräumt: ${path}: ${error.message}`),
      );
      if (removed.length) this.#log('info', `${removed.length} alte Worktrees entfernt.`);
    }
    await removeEmptyRunDirs(this.#dataDir, (name) =>
      [...this.#runs.values()].some(
        (run) => !run.done && (name === run.id || name === `card-${run.cardId}`),
      ),
    );
  }

  /** Cancels active runs, reports them if connected and disconnects. */
  async stop(): Promise<void> {
    if (this.#stopped) return;
    this.#stopped = true;
    if (this.#cleanupTimer) clearInterval(this.#cleanupTimer);
    if (this.#reconnect) clearTimeout(this.#reconnect);
    const runs = [...this.#runs.values()].filter((run) => !run.done);
    for (const run of runs) this.#stopRun(run, 'runner_stopped');
    await Promise.all(runs.map((run) => run.finished));
    await this.#cleaning;
    this.#disconnect();
  }

  get activeRuns(): number {
    return [...this.#runs.values()].filter((run) => !run.done).length;
  }

  #log(level: LogLevel, message: string): void {
    this.#options.log?.(level, message);
  }

  async #connect(): Promise<void> {
    let connection: Connection;
    try {
      connection = await this.#options.connect();
    } catch (error) {
      if (error instanceof AuthError) return this.#fatal(error.message);
      this.#log('warn', `Keine Verbindung zum Server: ${(error as Error).message}`);
      return this.#retry();
    }
    if (this.#stopped) return connection.close();
    this.#connection = connection;
    connection.onMessage((data) => this.#receive(data));
    connection.onClose(() => {
      if (this.#connection !== connection) return;
      this.#disconnect();
      if (!this.#stopped) {
        this.#log('warn', 'Verbindung zum Server getrennt.');
        this.#retry();
      }
    });
    this.#send({
      type: 'hello',
      protocol_version: RUNNER_PROTOCOL_VERSION,
      version: this.#options.version ?? RUNNER_VERSION,
      capabilities: this.#capabilities!,
      limits: this.#options.limits,
      running_runs: [...this.#runs.keys()],
    });
  }

  #retry(): void {
    if (this.#stopped) return;
    const min = this.#options.reconnectMinMs ?? 1_000;
    const max = this.#options.reconnectMaxMs ?? 30_000;
    this.#delay = Math.min(max, this.#delay ? this.#delay * 2 : min);
    this.#reconnect = setTimeout(() => void this.#connect(), this.#delay);
  }

  #disconnect(): void {
    const connection = this.#connection;
    this.#connection = null;
    this.#welcomed = false;
    this.#claimPending = false;
    if (this.#heartbeat) clearInterval(this.#heartbeat);
    this.#heartbeat = null;
    connection?.close();
  }

  #fatal(message: string): void {
    this.#log('error', message);
    void this.stop().then(() => this.#options.onFatal?.(message));
  }

  #send(message: WireToServer): void {
    this.#connection?.send(JSON.stringify(message));
  }

  #receive(data: string): void {
    let message: WireToRunner;
    try {
      message = wireToRunnerSchema.parse(JSON.parse(data));
    } catch {
      // Never log the content: an assignment carries secrets.
      this.#log('warn', 'Unverständliche Nachricht vom Server ignoriert.');
      return;
    }
    switch (message.type) {
      case 'welcome':
        return this.#welcome(message.runner_id);
      case 'error':
        if (['runner.replaced', 'protocol.incompatible'].includes(message.code)) {
          return this.#fatal(message.message);
        }
        this.#log('warn', `Server meldet: ${message.message}`);
        return;
      case 'assign':
        return this.#assign(message);
      case 'ack': {
        const run = this.#runs.get(message.run_id);
        run?.outbox.delete(message.ref);
        if (run && message.ref === 'finished') {
          this.#runs.delete(run.id);
          const done = this.#options.onSingleRunComplete;
          if (done) void this.stop().then(done);
        }
        return;
      }
      case 'cancel': {
        const run = this.#runs.get(message.run_id);
        if (run) {
          if (!run.done) this.#stopRun(run, 'cancelled');
          return;
        }
        // Unknown here: report it as cancelled so that the server can close it.
        this.#send({
          type: 'finished',
          run_id: message.run_id,
          status: 'cancelled',
          exit_reason: 'run_not_found',
          result: null,
          usage: null,
          session_ref: null,
        });
        return;
      }
      case 'input': {
        const run = this.#runs.get(message.run_id);
        if (!run || run.done) return;
        if (run.handle) void run.handle.sendInput(message.text).catch(() => {});
        else run.inputs.push(message.text);
        return;
      }
      case 'approval': {
        const handle = this.#runs.get(message.run_id)?.handle;
        void handle
          ?.approval?.(message.approval_id, message.decision, message.note)
          .catch(() => {});
        return;
      }
      case 'terminal_control': {
        const run = this.#runs.get(message.run_id);
        if (run && !run.done) run.handle?.terminal?.(message.control);
        return;
      }
      case 'example': {
        const { request_id } = message;
        if (this.#exampleRunning)
          return this.#send({ type: 'example_result', request_id, reason: 'failed' });
        this.#exampleRunning = true;
        void localExample(this.#dataDir)
          .catch(() => 'failed' as const)
          .then((reason) => this.#send({ type: 'example_result', request_id, reason }))
          .finally(() => {
            this.#exampleRunning = false;
          });
        return;
      }
      case 'scan':
        void this.#scan(message.request_id);
        return;
      case 'config':
        return;
    }
  }

  async #scan(requestId: string): Promise<void> {
    const root = projectsRoot(this.#options.projectsRoot ?? process.env.WERKBANK_PROJECTS_ROOT);
    const answer = { type: 'scan_result' as const, request_id: requestId, root };
    if (!root) return this.#send({ ...answer, repos: [], error: 'not_configured' });
    try {
      this.#send({
        ...answer,
        repos: await scanRepos(root, !!this.#options.localRepoRoot),
        error: null,
      });
    } catch (error) {
      this.#send({ ...answer, repos: [], error: (error as Error).message });
    }
  }

  #welcome(runnerId: string): void {
    this.runnerId = runnerId;
    this.#welcomed = true;
    this.#delay = 0;
    this.#log('info', 'Mit dem Server verbunden.');
    for (const run of this.#runs.values()) {
      for (const data of run.outbox.values()) this.#connection?.send(data);
      // A restarted server has forgotten the terminals.
      if (run.terminal && !run.done) {
        this.#send({ type: 'terminal_state', run_id: run.id, held: run.terminal.held });
      }
    }
    this.#heartbeat = setInterval(
      () => this.#send({ type: 'heartbeat', running_runs: [...this.#runs.keys()] }),
      this.#options.heartbeatMs ?? HEARTBEAT_INTERVAL_MS,
    );
    this.#claim();
  }

  #claim(): void {
    if (!this.#welcomed || this.#stopped || this.#claimPending) return;
    if (this.#options.onSingleRunComplete && this.#runs.size) return;
    if (this.activeRuns >= this.#options.limits.max_parallel) return;
    this.#claimPending = true;
    this.#send({ type: 'claim' });
  }

  #assign(assignment: Assignment): void {
    this.#claimPending = false;
    const id = assignment.run.id;
    if (
      this.#runs.has(id) ||
      this.#stopped ||
      (this.#options.onSingleRunComplete && this.#runs.size)
    )
      return;
    const redactor = createRedactor();
    for (const token of mcpSecrets(assignment.mcp_config)) redactor.addSecret(token);
    for (const [name, secret] of Object.entries(assignment.secrets)) {
      // Redacting an address would garble the pull request address.
      if (PUBLIC_RUN_VALUES.has(name)) continue;
      redactor.addSecret(secret);
      redactor.addSecret(Buffer.from(`x-access-token:${secret}`).toString('base64'));
    }
    const run: ActiveRun = {
      id,
      cardId: assignment.card.id,
      seq: 0,
      done: false,
      outbox: new Map(),
      abort: new AbortController(),
      stopReason: null,
      handle: null,
      terminal: null,
      inputs: [],
      redactor,
      asked: new AskWatch(),
      reported: new ReportWatch(),
      finished: Promise.resolve(),
    };
    this.#runs.set(id, run);
    run.finished = this.#execute(run, assignment);
    this.#claim();
  }

  #report(run: ActiveRun, ref: Ref, message: WireToServer): void {
    const data = JSON.stringify(message);
    run.outbox.set(ref, data);
    if (this.#welcomed) this.#connection?.send(data);
  }

  #emit(run: ActiveRun, event: RunEventData): void {
    // An executor given up after a cancel may still produce events.
    if (run.done) return;
    const seq = run.seq++;
    const clean = truncate(run.redactor.redactDeep(event));
    this.#report(run, seq, { type: 'event', run_id: run.id, seq, event: clean });
  }

  /** The screen of a web terminal is live only: redacted, sent once, never stored for resending. */
  #terminalSink(run: ActiveRun): TerminalSink {
    const open = () => {
      if (run.terminal) return run.terminal;
      // Credentials of the runner itself reach the agent's environment and could show up.
      for (const [name, value] of Object.entries(process.env)) {
        if (value && /(TOKEN|SECRET|PASSWORD|_KEY)$/.test(name)) run.redactor.addSecret(value);
      }
      const stream = createTerminalStream(run.redactor.redact, (data) => {
        if (this.#welcomed) this.#send({ type: 'terminal_output', run_id: run.id, data });
      });
      return (run.terminal = { stream, held: false });
    };
    return {
      output: (data) => {
        if (!run.done) open().stream.push(data);
      },
      state: (held) => {
        if (run.done) return;
        open().held = held;
        this.#send({ type: 'terminal_state', run_id: run.id, held });
      },
    };
  }

  #stopRun(run: ActiveRun, reason: StopReason): void {
    if (run.stopReason) return;
    run.stopReason = reason;
    run.abort.abort(new Error(reason));
    void run.handle?.cancel().catch(() => {});
  }

  async #execute(run: ActiveRun, assignment: Assignment): Promise<void> {
    const { run: record, limits } = assignment;
    const runDir = join(this.#dataDir, 'runs', run.id);
    const timeout = setTimeout(
      () => this.#stopRun(run, 'timed_out'),
      limits.max_runtime_min * 60_000,
    );
    let workspace: Workspace | null = null;
    const readOnly = assignment.card.fields[READ_ONLY_FIELD] === true;
    let outcome: RunOutcome;
    try {
      this.#emit(run, { type: 'status', payload: { status: 'preparing' } });
      const executor = this.#options.executors.find((e) => e.id === record.executor);
      if (!executor) throw new Error(`Executor „${record.executor}“ gibt es hier nicht.`);
      if (this.#capabilities?.agent_auth?.[record.executor] === 'missing')
        throw new Error('Anmeldung im Runner fehlt: ' + record.executor);
      const configured = executionProfileOf(assignment.project.defaults);
      if (!configured || configured === 'isolated' || assignment.execution_profile === 'isolated') {
        throw new Error('execution.vm_unavailable');
      }
      const noShell = configured === 'no_shell' || assignment.execution_profile === 'no_shell';

      if (
        limits.strict_cost_micros !== undefined &&
        (process.env.NODE_ENV !== 'test' ||
          record.executor !== 'fake' ||
          executor.strictCostFixture !== true)
      ) {
        throw new Error('costs.unbounded');
      }

      // Without a repository the folder is per card: agent CLIs find a session again only in the
      // folder it started in (answers to questions continue it).
      const restricted = !assignment.repo && assignment.card.kind !== 'code';
      const restriction =
        restrictionOf(assignment.mcp_config) ?? (noShell ? 'no_shell' : undefined);
      if (['research', 'action'].includes(assignment.card.kind) && !restriction) {
        throw new Error('Shell-Sperre im Auftrag fehlt.');
      }
      if ((restricted || restriction) && !executor.restrictsTools) {
        throw new Error(
          `Executor „${record.executor}“ kann die Werkzeuge nicht beschränken und darf diesen Lauf nicht starten.`,
        );
      }
      let workdir = restricted
        ? join(this.#dataDir, 'runs', `card-${assignment.card.id}`)
        : join(runDir, 'work');
      // The run's own folder holds `mcp.json`, outside of what the agent works in.
      await mkdir(runDir, { recursive: true, mode: 0o700 });
      await mkdir(workdir, { recursive: true, mode: 0o700 });
      if (assignment.repo) {
        const input = {
          repo: assignment.repo,
          project: assignment.project,
          card: assignment.card,
          attempt: record.attempt,
          runnerId: this.runnerId!,
          token: assignment.secrets.WERKBANK_GIT_TOKEN,
          baseUrl: assignment.secrets.WERKBANK_GIT_BASE_URL,
          signal: run.abort.signal,
        };
        const empty = newProjectOf(assignment.mcp_config)?.empty
          ? await this.worktrees.prepareEmpty(input)
          : null;
        workspace = empty ?? (await this.worktrees.prepare(input));
        workdir = workspace.workdir;
      } else if (assignment.card.kind === 'code') {
        throw new Error('Für diese Karte ist kein Repository hinterlegt.');
      }
      this.#report(run, 'workspace', {
        type: 'workspace',
        run_id: run.id,
        workdir,
        branch: workspace?.branch ?? null,
      });

      const checksTools =
        workspace &&
        assignment.repo &&
        assignment.card.kind === 'code' &&
        !restriction &&
        !readOnly &&
        record.executor !== 'fake';
      if (checksTools && assignment.repo) {
        if (
          assignment.card.agent_config.repo_id &&
          assignment.card.agent_config.repo_id !== assignment.repo.id
        )
          throw new Error('Das Repository passt nicht zur Karte.');
        const { tools, missing } = checkWorkspace(workdir);
        this.#emit(run, {
          type: 'log',
          payload: {
            level: 'info',
            message: 'Repository ' + assignment.repo.name + ' · ' + tools.join(', '),
          },
        });
        if (missing.length) {
          this.#emit(run, {
            type: 'log',
            payload: { level: 'warn', message: 'Nicht im Runner gefunden: ' + missing.join(', ') },
          });
        }
      }
      const setup = assignment.project.defaults.setup_command;
      if (workspace && setup && !readOnly && !restriction) await this.#setup(run, setup, workdir);
      if (checksTools) assertRequiredTools(assignment.project.defaults.required_tools);

      let mcpConfigPath: string | null = null;
      if (assignment.mcp_config) {
        mcpConfigPath = join(runDir, 'mcp.json');
        const config = localMcpConfig(assignment.mcp_config, this.#connection?.serverUrl);
        await writeFile(mcpConfigPath, JSON.stringify(config), { mode: 0o600 });
      }
      run.abort.signal.throwIfAborted();
      // The agent of a read-only run has no shell, so the history comes with the prompt.
      const commits = readOnly && workspace ? await recentCommits(workdir) : null;

      run.handle = await executor.start({
        runId: run.id,
        workdir,
        prompt: commits
          ? `${assignment.prompt}\n\n## Letzte Commits\n\n${commits}`
          : assignment.prompt,
        readOnly,
        mcpConfigPath,
        env: agentEnv(process.env, assignment.secrets, noShell),
        model: record.model,
        maxRuntimeMin: limits.max_runtime_min,
        maxCostUsd: limits.max_cost_usd,
        strictCostMicros: limits.strict_cost_micros,
        display: this.#options.display ?? displayFrom(process.env.WERKBANK_DISPLAY),
        label: `${assignment.project.slug.toUpperCase()}-${assignment.card.number}`,
        restrict: restriction,
        terminal: this.#terminalSink(run),
        resumeSessionRef: noShell ? null : record.session_ref,
        // A column trigger may set the level; its restriction also takes the web tools.
        ...(restricted
          ? {
              builtinTools:
                noShell || restriction === 'every_step'
                  ? []
                  : builtinToolsFor(assignment.card, assignment.project),
            }
          : {}),
      });
      // A cancel may have arrived while the executor was starting.
      if (run.abort.signal.aborted) void run.handle.cancel().catch(() => {});
      else this.#emit(run, { type: 'status', payload: { status: 'running' } });
      for (const text of run.inputs.splice(0)) await run.handle.sendInput(text);

      outcome = await this.#follow(run, run.handle, limits.max_cost_usd);
      // A run that waits for the human (question, approval) or may only plan or read is not
      // done: nothing to test or publish yet.
      const planning = restriction === 'plan';
      if (noShell && workspace && outcome.status === 'succeeded' && !run.stopReason && !planning) {
        const reported = run.reported.report;
        const result = {
          ...outcome.result,
          ...reported,
          summary: reported?.summary ?? outcome.result?.summary ?? assignment.card.title,
        };
        delete result.tests;
        delete result.pr_url;
        delete result.revision;
        result.open_points = [
          'Tests und Veröffentlichung übersprungen: Der Lauf hatte keine Shell.',
          ...(result.open_points ?? []),
        ];
        outcome = { ...outcome, result };
      }
      if (
        this.#options.afterRun &&
        !run.stopReason &&
        !readOnly &&
        !noShell &&
        !planning &&
        !run.asked.pending
      ) {
        // The pull request carries the agent's report, without secrets.
        const reported = run.reported.report;
        outcome = await this.#options.afterRun({
          assignment,
          workspace,
          outcome: {
            ...outcome,
            result: run.redactor.redactDeep(
              reported ? { ...outcome.result, ...reported } : outcome.result,
            ),
          },
          emit: (event) => this.#emit(run, event),
          signal: run.abort.signal,
          ...(assignment.secrets.WERKBANK_GIT_GRANT
            ? {
                repositoryToken: async (capability) => {
                  const server = this.#connection?.serverUrl;
                  const path = assignment.secrets.WERKBANK_GIT_GRANT_PATH;
                  if (!server || path !== '/api/runner-git/credential')
                    throw new Error('Der GitHub-App-Zugang für den Lauf ist nicht erreichbar.');
                  const response = await fetch(server.replace(/\/+$/, '') + path, {
                    method: 'POST',
                    headers: {
                      Authorization: `Bearer ${assignment.secrets.WERKBANK_GIT_GRANT}`,
                      'Content-Type': 'application/json',
                    },
                    body: JSON.stringify({ capability }),
                    redirect: 'error',
                    signal: AbortSignal.any([run.abort.signal, AbortSignal.timeout(15_000)]),
                  });
                  if (!response.ok) {
                    await response.body?.cancel().catch(() => {});
                    throw new Error(
                      response.status === 403
                        ? 'GitHub-App-Zugriff verweigert. Prüfe die Repository-Freigabe und App-Rechte.'
                        : 'Der GitHub-App-Zugang für den Lauf ist nicht erreichbar.',
                    );
                  }
                  const { token } = (await response.json()) as { token?: string };
                  if (!token || typeof token !== 'string')
                    throw new Error('GitHub-App-Zugang fehlt.');
                  run.redactor.addSecret(token);
                  return token;
                },
              }
            : {}),
        });
      }
    } catch (error) {
      void run.handle?.cancel().catch(() => {});
      const message = (error as Error).message;
      if (!run.stopReason) this.#emit(run, { type: 'log', payload: { level: 'error', message } });
      outcome = {
        status: 'failed',
        exit_reason: run.handle ? 'executor_error' : 'prepare_failed',
        result: null,
        usage: null,
        session_ref: null,
      };
    } finally {
      clearTimeout(timeout);
      this.resources.releaseHolder(run.id);
      if (workspace) this.worktrees.release(workspace.workdir);
      if (workspace && readOnly) {
        await this.worktrees.remove(workspace.mirror, workspace.workdir).catch(() => {});
      }
    }
    await rm(join(runDir, 'mcp.json'), { force: true }).catch(() => {});
    removeIfEmpty(join(runDir, 'work'));
    removeIfEmpty(runDir);
    // The card's folder comes back under the same path for the next run of the card.
    const cardInUse = [...this.#runs.values()].some(
      (other) => other !== run && !other.done && other.cardId === run.cardId,
    );
    if (!cardInUse) removeIfEmpty(join(this.#dataDir, 'runs', `card-${run.cardId}`));

    if (run.stopReason) {
      const status =
        run.stopReason === 'cancelled' || run.stopReason === 'timed_out'
          ? run.stopReason
          : 'failed';
      const exit_reason =
        outcome.exit_reason === 'stop_unconfirmed' ? outcome.exit_reason : run.stopReason;
      outcome = { ...outcome, status, exit_reason };
    }
    run.terminal?.stream.flush();
    run.done = true;
    this.#report(run, 'finished', {
      type: 'finished',
      run_id: run.id,
      status: outcome.status,
      ...run.redactor.redactDeep({
        exit_reason: outcome.exit_reason,
        result: outcome.result,
        usage: outcome.usage,
        session_ref: outcome.session_ref,
      }),
    });
    this.#claim();
  }

  /** Forwards events until the executor ends; a hanging executor is given up after a cancel. */
  async #follow(run: ActiveRun, handle: RunHandle, maxCost: number | null): Promise<RunOutcome> {
    const pump = async () => {
      for await (const event of handle.events) {
        run.asked.see(event);
        run.reported.see(event);
        this.#emit(run, event);
        if (event.type !== 'usage' || maxCost === null) continue;
        if ((event.payload.cost_usd ?? 0) > maxCost) this.#stopRun(run, 'budget_exceeded');
      }
      return handle.wait();
    };
    let timer: NodeJS.Timeout | undefined;
    const gaveUp = new Promise<RunOutcome>((done) => {
      const arm = () => {
        timer = setTimeout(
          () =>
            done({
              status: 'cancelled',
              exit_reason: 'stop_unconfirmed',
              result: null,
              usage: null,
              session_ref: null,
            }),
          this.#options.cancelGraceMs ?? 30_000,
        );
      };
      if (run.abort.signal.aborted) arm();
      else run.abort.signal.addEventListener('abort', arm, { once: true });
    });
    try {
      return await Promise.race([pump(), gaveUp]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** `setup_command` of the project (PLAN 6.5 step 2), without the run's secrets. */
  async #setup(run: ActiveRun, command: string, cwd: string): Promise<void> {
    this.#emit(run, {
      type: 'log',
      payload: { level: 'info', message: `Einrichtung: ${command}` },
    });
    const result = await exec(command, [], {
      cwd,
      env: agentEnv(process.env),
      shell: true,
      signal: run.abort.signal,
      timeoutMs: SETUP_TIMEOUT_MS,
    });
    if (result.code !== 0) {
      const output = `${result.stdout}\n${result.stderr}`.trim().slice(-4000);
      throw new Error(`Einrichtung fehlgeschlagen (Code ${result.code}):\n${output}`);
    }
  }
}
